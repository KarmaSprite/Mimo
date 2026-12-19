CREATE TABLE IF NOT EXISTS local_preferences (
    id INTEGER PRIMARY KEY CHECK(id = 1), payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shift_series (
    entry_id TEXT PRIMARY KEY REFERENCES schedule_entries(id),
    series TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS imported_notes (
    note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('task','note'))
);
