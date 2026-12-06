-- Migration 17: the session that started a session through the harness
-- tools server's `start_session`, its starting session
-- (PROTO-HARNESS-TOOLS-R10, PROTO-CORE-API-R188). NULL for every other
-- session, so every session stored so far has none.
ALTER TABLE sessions ADD COLUMN started_by TEXT;

-- Deleting a session's row clears it from the sessions it started, in the
-- same statement, whichever way the row goes, so `started_by` always names
-- a session Core holds (R190). A trigger rather than a foreign key, so the
-- column can be dropped in place once the trigger is dropped first.
CREATE TRIGGER sessions_started_by_cleared AFTER DELETE ON sessions
BEGIN
    UPDATE sessions SET started_by = NULL WHERE started_by = OLD.id;
END;
