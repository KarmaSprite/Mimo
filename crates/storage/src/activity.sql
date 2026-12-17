-- Additive to v5. Older snapshots are still readable. No titles or note bodies.
CREATE TABLE IF NOT EXISTS activity_checkoffs (
    note_id TEXT UNIQUE REFERENCES notes(id) ON DELETE SET NULL,
    day TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS checkoff_day ON activity_checkoffs(day);
CREATE TABLE IF NOT EXISTS activity_pins (
    code TEXT PRIMARY KEY NOT NULL,
    earned TEXT NOT NULL
);
-- Restoring a checkoff to active undoes its credit, also for an older writer.
CREATE TRIGGER IF NOT EXISTS undo_checkoff AFTER UPDATE OF archived ON notes
WHEN OLD.archived = 1 AND NEW.archived = 0
BEGIN
    DELETE FROM activity_checkoffs WHERE note_id=NEW.id;
END;
CREATE INDEX IF NOT EXISTS activity_created ON notes(created_ms);
