-- Migration 17: the session that started a session through the harness
-- tools server's `start_session`, its starting session
-- (PROTO-HARNESS-TOOLS-R10, PROTO-CORE-API-R188). NULL for every other
-- session, so every session stored so far has none. Deleting the starting
-- session's row clears it in the same statement (R190), so it always names
-- a session Core holds.
ALTER TABLE sessions ADD COLUMN started_by TEXT
    REFERENCES sessions (id) ON DELETE SET NULL;
