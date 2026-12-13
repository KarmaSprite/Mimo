CREATE TABLE plan_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 0)
);
INSERT INTO plan_state (id, version) VALUES (1, 0);

CREATE TABLE blocks (
    id TEXT PRIMARY KEY NOT NULL,
    rev INTEGER NOT NULL CHECK (rev > 0),
    entry_id TEXT REFERENCES schedule_entries(id) ON DELETE CASCADE,
    memo_id TEXT REFERENCES notes(id) ON DELETE CASCADE,
    start_ms INTEGER NOT NULL,
    end_ms INTEGER NOT NULL CHECK (end_ms > start_ms),
    locked INTEGER NOT NULL CHECK (locked IN (0, 1)),
    CHECK ((entry_id IS NULL) <> (memo_id IS NULL))
);
CREATE INDEX block_entry ON blocks(entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX block_memo ON blocks(memo_id) WHERE memo_id IS NOT NULL;
CREATE INDEX block_range ON blocks(start_ms, end_ms);

-- Only the latest block operation can be undone. Clear its snapshot once stale.
CREATE TABLE block_undo (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    id TEXT NOT NULL,
    result_version INTEGER NOT NULL,
    changes_json TEXT
);
CREATE TRIGGER expire_block_undo AFTER UPDATE OF version ON plan_state BEGIN
    UPDATE block_undo SET changes_json = NULL WHERE changes_json IS NOT NULL;
END;

CREATE TRIGGER plan_note_insert AFTER INSERT ON notes BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_note_update AFTER UPDATE ON notes BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_note_delete AFTER DELETE ON notes BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_entry_insert AFTER INSERT ON schedule_entries BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_entry_update AFTER UPDATE ON schedule_entries BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_entry_delete AFTER DELETE ON schedule_entries BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER drop_inactive_entry_blocks AFTER UPDATE OF active ON schedule_entries
WHEN OLD.active = 1 AND NEW.active = 0 BEGIN
    DELETE FROM blocks WHERE entry_id = NEW.id;
END;

-- Origin changes can affect an entry's privacy or whether a memo is unscheduled.
CREATE TRIGGER plan_origin_insert AFTER INSERT ON entry_origins BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_origin_update AFTER UPDATE ON entry_origins BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_origin_delete AFTER DELETE ON entry_origins BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER plan_block_insert AFTER INSERT ON blocks BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_block_update AFTER UPDATE ON blocks BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER plan_block_delete AFTER DELETE ON blocks BEGIN
    UPDATE plan_state SET version = version + 1 WHERE id = 1;
END;
