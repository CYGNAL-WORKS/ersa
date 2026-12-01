-- Migration 16: Core keeps no mark of where a session came from
-- (FLOW-RESUME-SESSION-R31). Before this runs, in the same transaction,
-- Core forgets the sessions an earlier Core only listed from the backend's
-- records (`listed.rs`); every session left is one Core holds like any
-- other. The column's only constraint is its own CHECK, so SQLite drops it
-- in place.
ALTER TABLE sessions DROP COLUMN started_elsewhere;
