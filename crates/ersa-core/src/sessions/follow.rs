//! A session following its conversation (FLOW-RESUME-SESSION-R41, R42;
//! ADR 0042): when the backend carried a conversation on under a newer
//! record, the session Core holds in it moves to that record the next time
//! Core lists it, keeping its Ersa id, workspace, arrangement and the values
//! Core last asked the backend for.
//!
//! Which records carry which on is the adapter's to say: Core reads only
//! the earlier records it reports with each record it lists. The folders are
//! listed first, outside admission; each move is then one short operation in
//! admission, admitted only while nothing else is under way on the session
//! ([`Command::Move`]).

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use ersa_adapter::{RecordSummary, Transport};
use ersa_protocol::core_api::WorkspaceState;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use super::backend_only::{Folder, Listed, list_folders, summarize};
use super::{Handle, SessionManager, UNKNOWN_TIME, is_rfc3339, send_current_tile};
use crate::admission::{Command, RecordOf, RowChange};
use crate::lock;
use crate::persistence::SessionRow;

/// What reading a record's summary found.
enum Read {
    /// The backend no longer has it.
    Gone,
    Summary(RecordSummary),
    /// It could not be read in time.
    Unread,
}

/// What reading when a record was last active found.
#[derive(Clone)]
enum Activity {
    /// The backend no longer has it.
    Gone,
    /// Its last activity, `None` when it holds no usable time. Parsed, so
    /// that times with fractions of different lengths order as times.
    At(Option<OffsetDateTime>),
    /// It could not be read in time.
    Unread,
}

/// A move Core read from a folder's listing: `session` is on `from`, and
/// `to` carries its conversation on.
struct Found {
    handle: Arc<Handle>,
    from: String,
    to: String,
}

impl SessionManager {
    /// Has every session that is not running follow its conversation, then
    /// reads each record again, so what is listed or judged next is the
    /// record that carries the conversation on: for `session.list`
    /// (FLOW-RESUME-SESSION-R41), the sweep (FLOW-CLEAN-UP-R34) and
    /// `cleanup.list` (R35). Answers as [`Self::follow_conversations`] does.
    pub async fn follow_and_reread(
        &self,
        transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>,
    ) -> Option<HashSet<String>> {
        let unfollowed = self.follow_conversations(&transport_for).await;
        // Turns taken outside Ersa show, by each record (PROTO-CORE-API-R75).
        self.reread_records(&transport_for).await;
        unfollowed
    }

    /// Moves every session that is not running to the record that carries
    /// its conversation on, where one does (FLOW-RESUME-SESSION-R41): for
    /// `session.list`, and for the sweep, which judges a session's activity
    /// as `session.list` shows it.
    ///
    /// Each folder holding such a session is listed once, as
    /// `session.list_outside` lists it: its `ready` workspace's folder,
    /// counting only records that name it as their own, within the same
    /// bound, a folder that fails or does not answer moving nothing. Its
    /// listings and reads are its own, so they never make the Resume list
    /// incomplete or turn a bring-in away.
    ///
    /// Answers the workspaces whose sessions could not follow this time,
    /// because their turn did not come in time or their folder could not be
    /// listed, so the sweep judges none of their sessions
    /// (FLOW-CLEAN-UP-R34); `None` when the sessions could not be read, and
    /// so none followed.
    async fn follow_conversations(
        &self,
        transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>,
    ) -> Option<HashSet<String>> {
        // Every session Core holds, in the order it stored them: which ones
        // a record carries on, and which wins when several do.
        let rows = match self.store.sessions().await {
            Ok(rows) => rows,
            Err(e) => {
                tracing::warn!(error = %e, "could not read the sessions to follow their conversations");
                return None;
            }
        };

        // The sessions that may move: stopped, stored, with a record of
        // their own and no delete marked. Admission decides again as each
        // moves; this only keeps folders with none from being listed.
        let handles: HashMap<String, Arc<Handle>> = self
            .handles()
            .into_iter()
            .map(|handle| (handle.id.clone(), handle))
            .collect();
        let movable = |row: &SessionRow| {
            let Some(handle) = handles.get(&row.id) else {
                return false;
            };
            handle.live().is_none()
                && !self.admission.starting(&row.id)
                && row.backend_session_id.is_some()
                && row.deleting.is_none()
        };

        // One folder for each backend and workspace that holds one.
        let mut folders: Vec<Folder> = Vec::new();
        let mut seen = HashSet::new();
        for row in rows.iter().filter(|row| movable(row)) {
            if !seen.insert((row.backend.clone(), row.workspace_id.clone())) {
                continue;
            }
            let (Some(adapter), Some(transport)) =
                (self.adapter(&row.backend), transport_for(&row.host_id))
            else {
                continue;
            };
            let workspace = match self.store.workspace(row.workspace_id.clone()).await {
                Ok(Some(workspace)) if workspace.state == WorkspaceState::Ready => workspace,
                Ok(_) => continue,
                Err(e) => {
                    tracing::warn!(workspace = %row.workspace_id, error = %e, "could not read the workspace to follow its sessions");
                    continue;
                }
            };
            folders.push(Folder {
                adapter,
                transport,
                workspace,
                host_id: row.host_id.clone(),
            });
        }
        let mut unfollowed = HashSet::new();
        if folders.is_empty() {
            return Some(unfollowed);
        }

        // Each workspace's turn, from admission (FLOW-RESUME-SESSION-R41,
        // FLOW-CLEAN-UP-R34): a run following one of them now finishes
        // first, and what it moved is read below. Taken in order of the
        // workspace's id, so two runs never wait on each other; held until
        // this returns. A workspace whose turn did not come in time is left.
        let mut workspaces: Vec<String> = folders.iter().map(|f| f.workspace.id.clone()).collect();
        workspaces.sort();
        workspaces.dedup();
        let mut turns = Vec::with_capacity(workspaces.len());
        for workspace in workspaces {
            match self
                .admission
                .follow(&workspace, self.limits.follow_turn)
                .await
            {
                Ok(turn) => turns.push(turn),
                Err(refusal) => {
                    tracing::warn!(%workspace, ?refusal, "the workspace's sessions did not follow their conversation this time");
                    // Its folder was not listed, so what was known of its
                    // sessions' earlier records may be out of date.
                    for folder in folders.iter().filter(|f| f.workspace.id == workspace) {
                        self.learn_earlier(folder, None).await;
                    }
                    folders.retain(|folder| folder.workspace.id != workspace);
                    unfollowed.insert(workspace);
                }
            }
        }
        if folders.is_empty() {
            return Some(unfollowed);
        }
        let rows = match self.store.sessions().await {
            Ok(rows) => rows,
            Err(e) => {
                tracing::warn!(error = %e, "could not read the sessions to follow their conversations");
                return None;
            }
        };
        // A listing that outlived its bound in an earlier run is not begun
        // again while it runs: a file system that stopped answering holds
        // one thread per folder.
        let listings = list_folders(&folders, &self.following_in_flight).await;

        // Every record a session's row holds: no session moves onto one.
        let held: HashSet<(String, String)> = rows
            .iter()
            .filter_map(|row| Some((row.backend.clone(), row.backend_session_id.clone()?)))
            .collect();

        for (folder, listed) in folders.iter().zip(listings) {
            // A folder that could not be listed says nothing of its sessions.
            let Some(listed) = listed else {
                unfollowed.insert(folder.workspace.id.clone());
                self.learn_earlier(folder, None).await;
                continue;
            };
            let backend = folder.adapter.backend().to_string();
            // The records that carry on each record's conversation, leaving
            // out any a session holds.
            let mut carried_on: HashMap<&str, Vec<&str>> = HashMap::new();
            for (record, earlier) in &listed {
                if held.contains(&(backend.clone(), record.clone())) {
                    continue;
                }
                for e in earlier {
                    carried_on
                        .entry(e.as_str())
                        .or_default()
                        .push(record.as_str());
                }
            }
            // Each movable session in this folder, and the record it would
            // move to.
            let mut found = Vec::new();
            for row in rows.iter().filter(|row| {
                movable(row) && row.backend == backend && row.workspace_id == folder.workspace.id
            }) {
                let from = row.backend_session_id.clone().unwrap_or_default();
                let Some(targets) = carried_on.get(from.as_str()) else {
                    continue;
                };
                let Some(to) = self.latest_of(folder, targets).await else {
                    continue;
                };
                // Of every session in the conversation, only the one whose
                // record was used last moves.
                let earlier = &listed[&to];
                if self.last_used(folder, &rows, &backend, earlier).await != Some(row.id.as_str()) {
                    continue;
                }
                let handle = Arc::clone(&handles[&row.id]);
                found.push(Found { handle, from, to });
            }
            for found in found {
                self.move_to(found).await;
            }
            // Read once the moves are made, so a session that moved learns
            // its new record's.
            self.learn_earlier(folder, Some(&listed)).await;
        }
        Some(unfollowed)
    }

    /// Takes what `listed`, the folder's listing, says of the earlier
    /// records of each session Core holds there: whether anything of its
    /// conversation stays once its record is deleted
    /// (FLOW-ARCHIVE-DELETE-SESSION-R16). A session whose record the listing
    /// holds learns the earlier records the adapter reported with it; one
    /// whose record it does not hold (gone, or itself an earlier record of a
    /// record listed there), and every one when the folder could not be
    /// listed (`None`), is not known.
    ///
    /// A session whose earlier records are known then dates from them
    /// ([`Self::date_from_earlier`]); while they are not, its date stays.
    async fn learn_earlier(&self, folder: &Folder, listed: Option<&Listed>) {
        let backend = folder.adapter.backend();
        let mut learned = Vec::new();
        for handle in self.handles() {
            if handle.backend != backend || handle.workspace_id != folder.workspace.id {
                continue;
            }
            // The record the session is on now, a move just made included.
            let Some(row) = handle.stored_row() else {
                continue;
            };
            let earlier = listed.and_then(|listed| {
                let record = row.backend_session_id.as_ref()?;
                listed.get(record).cloned()
            });
            lock(&handle.presented).earlier_records = earlier.clone();
            if let Some(earlier) = earlier {
                learned.push((handle, earlier));
            }
        }
        self.date_from_earlier(folder, learned).await;
    }

    /// Dates each of `learned`'s sessions from the first entries of the
    /// earlier records the adapter reported with its record, read from the
    /// backend now, when its conversation began before its record
    /// (FLOW-RESUME-SESSION-R44): a record the backend no longer has does
    /// not count, and while one can't be read the session keeps the date
    /// it was last given, also once it has moved to a record begun later.
    /// A change is sent on the session's tile.
    pub(super) async fn date_from_earlier(
        &self,
        folder: &Folder,
        learned: Vec<(Arc<Handle>, Vec<String>)>,
    ) {
        // Each earlier record once, however many sessions name it.
        let records: Vec<&str> = learned
            .iter()
            .flat_map(|(_, earlier)| earlier.iter().map(String::as_str))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let reads: HashMap<&str, Read> = records
            .iter()
            .copied()
            .zip(self.reads(folder, &records).await)
            .collect();
        for (handle, earlier) in &learned {
            let redated = {
                let mut presented = lock(&handle.presented);
                let dated = presented.date_created();
                presented.earlier_began = match conversation_began(earlier, &reads) {
                    Some(began) => began,
                    // Nothing has dated the session yet, as when its own
                    // record could not be read either: there is no date to
                    // keep, and the placeholder is none.
                    None if dated == UNKNOWN_TIME => presented.earlier_began.clone(),
                    // Held as the date to keep, so a record begun later,
                    // as one moved to, does not change it until the read
                    // answers again.
                    None => Some(dated.clone()),
                };
                presented.date_created() != dated
            };
            // Every tile carries the date created (PROTO-CORE-API-R105).
            if redated {
                send_current_tile(&self.tiles, handle);
            }
        }
    }

    /// Of `targets`, records that each carry one conversation on, the one
    /// last active latest (FLOW-RESUME-SESSION-R43): a record whose last
    /// activity can't be read, as when it holds no conversation entry or its
    /// read fails or runs out of time, counts as earlier than every record
    /// whose can, and ties go to the lowest backend id. A record gone since
    /// the listing is no target, and with none left there is none. One alone
    /// is read too, so that a record gone since the listing is never moved to.
    async fn latest_of(&self, folder: &Folder, targets: &[&str]) -> Option<String> {
        let mut latest: Option<(Option<OffsetDateTime>, String)> = None;
        for (target, read) in targets.iter().zip(self.activities(folder, targets).await) {
            let at = match read {
                Activity::At(at) => at,
                Activity::Unread => None,
                // Gone since the listing.
                Activity::Gone => continue,
            };
            let candidate = (at, target.to_string());
            let later = match &latest {
                None => true,
                // Later activity wins; of equal ones, the lower id.
                Some((best_at, best_id)) => {
                    candidate.0 > *best_at || (candidate.0 == *best_at && candidate.1 < *best_id)
                }
            };
            if later {
                latest = Some(candidate);
            }
        }
        latest.map(|(_, id)| id)
    }

    /// Of the sessions Core holds on `earlier`, the records one record
    /// carries on, the one whose record was last active latest, a record
    /// whose last activity can't be read, one that is gone included, being
    /// earlier than any that can; of those still tied, the one stored first
    /// (FLOW-RESUME-SESSION-R41). Running and deleting sessions count: when
    /// one of them wins, no session moves.
    async fn last_used<'a>(
        &self,
        folder: &Folder,
        rows: &'a [SessionRow],
        backend: &str,
        earlier: &[String],
    ) -> Option<&'a str> {
        let contenders: Vec<&SessionRow> = rows
            .iter()
            .filter(|row| {
                row.backend == backend
                    && row
                        .backend_session_id
                        .as_ref()
                        .is_some_and(|id| earlier.contains(id))
            })
            .collect();
        if let [only] = contenders.as_slice() {
            return Some(only.id.as_str());
        }
        let records: Vec<&str> = contenders
            .iter()
            .filter_map(|row| row.backend_session_id.as_deref())
            .collect();
        let activities = self.activities(folder, &records).await;
        let mut winner: Option<(Option<OffsetDateTime>, &'a str)> = None;
        // `rows` is in the order Core stored them, so a later contender
        // wins only with a later time.
        for (row, read) in contenders.iter().zip(activities) {
            let at = match read {
                Activity::At(at) => at,
                Activity::Gone | Activity::Unread => None,
            };
            let later = match &winner {
                None => true,
                Some((best, _)) => at > *best,
            };
            if later {
                winner = Some((at, row.id.as_str()));
            }
        }
        winner.map(|(_, id)| id)
    }

    /// When each of `records` was last active, read at once, each within
    /// the summary's bound.
    async fn activities(&self, folder: &Folder, records: &[&str]) -> Vec<Activity> {
        let reads = self.reads(folder, records).await;
        reads
            .into_iter()
            .map(|read| match read {
                Read::Summary(summary) => Activity::At(
                    summary
                        .last_activity_at
                        .filter(|at| is_rfc3339(at))
                        .and_then(|at| OffsetDateTime::parse(&at, &Rfc3339).ok()),
                ),
                Read::Gone => Activity::Gone,
                Read::Unread => Activity::Unread,
            })
            .collect()
    }

    /// The summary of each of `records`, read at once, each within the
    /// summary's bound.
    async fn reads(&self, folder: &Folder, records: &[&str]) -> Vec<Read> {
        let mut reads = tokio::task::JoinSet::new();
        for (index, record) in records.iter().enumerate() {
            let read = summarize(
                Arc::clone(&self.following_summaries),
                Arc::clone(&folder.adapter),
                Arc::clone(&folder.transport),
                folder.workspace.path.clone(),
                record.to_string(),
            );
            reads.spawn(async move { (index, read.await) });
        }
        // A read whose task did not answer was not read.
        let mut summaries: Vec<Read> = records.iter().map(|_| Read::Unread).collect();
        while let Some(done) = reads.join_next().await {
            let Ok((index, read)) = done else {
                continue;
            };
            summaries[index] = match read {
                Ok(Some(summary)) => Read::Summary(summary),
                Ok(None) => Read::Gone,
                Err(e) => {
                    tracing::warn!(record = %records[index], error = %e, "could not read a record's summary");
                    Read::Unread
                }
            };
        }
        summaries
    }

    /// Moves the session to the record that carries its conversation on, as
    /// one operation in admission, which refuses it when anything else is
    /// under way on the session, it is no longer on the record the listing
    /// was read for, or another session holds the new record
    /// (FLOW-RESUME-SESSION-R42). Then every window hears of it.
    async fn move_to(&self, found: Found) {
        let Found { handle, from, to } = found;
        let command = Command::Move {
            session: handle.id.clone(),
            from,
            to: RecordOf {
                backend: handle.backend.clone(),
                id: to.clone(),
            },
        };
        let moving = match self.admission.command(command).await {
            Ok(moving) => moving,
            Err(refusal) => {
                tracing::debug!(session = %handle.id, ?refusal, "the session did not move to its conversation's newer record");
                return;
            }
        };
        if let Err(e) = self
            .store
            .set_backend_session_id(handle.id.clone(), to.clone())
            .await
        {
            tracing::warn!(session = %handle.id, error = %e, "could not store the record the session moved to");
            return;
        }
        if self.wrote(&handle, RowChange::BackendId(to)).is_err() {
            return;
        }
        // The move ends once its new backend id is stored: what waited for it
        // acts on the new record.
        drop(moving);
        tracing::info!(session = %handle.id, "the session moved to its conversation's newer record");
        send_current_tile(&self.tiles, &handle);
    }
}

/// When a conversation began, from `reads` of its earlier records
/// `earlier`: the earliest first entry among them, a record the backend no
/// longer has, or one with no usable time, not counting
/// (FLOW-RESUME-SESSION-R44). `Some(None)` when none counts; `None` when
/// one could not be read, so what was known stands.
fn conversation_began(earlier: &[String], reads: &HashMap<&str, Read>) -> Option<Option<String>> {
    let mut earliest: Option<(OffsetDateTime, String)> = None;
    for record in earlier {
        match reads.get(record.as_str()) {
            Some(Read::Summary(summary)) => {
                // The record's wrapper is the backend's: a time that is not
                // in Core's form is not used.
                let Some(at) = summary.created_at.as_ref().filter(|at| is_rfc3339(at)) else {
                    continue;
                };
                let Ok(parsed) = OffsetDateTime::parse(at, &Rfc3339) else {
                    continue;
                };
                if earliest.as_ref().is_none_or(|(best, _)| parsed < *best) {
                    earliest = Some((parsed, at.clone()));
                }
            }
            Some(Read::Gone) => {}
            Some(Read::Unread) | None => return None,
        }
    }
    Some(earliest.map(|(_, at)| at))
}
