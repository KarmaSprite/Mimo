-- Only the current session can be continued, including after natural completion.
-- Keep elapsed time on stop/switch. Never copy a title or update an agenda item.
CREATE TABLE focus_sessions (
    id INTEGER PRIMARY KEY,
    task_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('running','paused','finished','stopped')),
    started_ms INTEGER NOT NULL,
    checkpoint_ms INTEGER NOT NULL,
    elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms BETWEEN 0 AND target_ms),
    target_ms INTEGER NOT NULL CHECK (target_ms > 0),
    ended_ms INTEGER,
    current INTEGER NOT NULL CHECK (current IN (0,1)),
    CHECK ((state IN ('finished','stopped')) = (ended_ms IS NOT NULL))
);
CREATE UNIQUE INDEX one_current_focus ON focus_sessions(current) WHERE current = 1;

-- Recompute from the canonical schedule. A move invalidates the old trigger,
-- and undo restores its former receipt instead of sending it a second time.
CREATE INDEX clock_entries ON schedule_entries(reminder_min)
    WHERE active = 1 AND reminder_min IS NOT NULL;
CREATE VIEW clock_sources AS
    SELECT 'entry:' || id AS task_id,
           coalesce(json_extract(value_json,'$.dueMs'), json_extract(value_json,'$.startMs'))
             - 60000 * reminder_min AS fire_ms
    FROM schedule_entries
    WHERE active = 1 AND reminder_min IS NOT NULL
    UNION ALL
    SELECT 'course:' || id,
           json_extract(local_json,'$.start_ms') - 60000 * json_extract(local_json,'$.reminder_min')
    FROM course_instances
    WHERE NOT missing AND NOT review AND json_extract(local_json,'$.reminder_min') IS NOT NULL;

CREATE TABLE clock_reminders (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL,
    fire_ms INTEGER NOT NULL,
    occurrence INTEGER NOT NULL CHECK (occurrence >= 0),
    due_ms INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','held','claimed','inbox','sent','dismissed')),
    claim_id TEXT,
    missed INTEGER NOT NULL DEFAULT 0 CHECK (missed IN (0,1)),
    CHECK ((state = 'claimed') = (claim_id IS NOT NULL)),
    UNIQUE (task_id, fire_ms, occurrence)
);
CREATE INDEX clock_due ON clock_reminders(state, due_ms);
CREATE VIEW clock_live AS
    SELECT r.* FROM clock_reminders r
    JOIN clock_sources s ON r.task_id = s.task_id AND r.fire_ms = s.fire_ms;

-- Project the current privacy setting of every origin at read time. Block
-- labels resolve through their parent, so a mask change needs no cache flush.
CREATE VIEW clock_labels AS
    SELECT 'memo' AS kind, id,
           CASE WHEN NOT masked THEN coalesce(nullif(trim(title),''),
                nullif(substr(trim(plain),1,80),''),'图片备忘') END AS title
    FROM notes WHERE deleted_ms IS NULL AND NOT archived
    UNION ALL
    SELECT 'entry', e.id,
           CASE WHEN NOT e.retained_mask AND NOT EXISTS (
               SELECT 1 FROM entry_origins o JOIN notes n ON o.note_id = n.id
               WHERE o.entry_id = e.id AND n.masked = 1
           ) THEN json_extract(e.value_json,'$.title') END
    FROM schedule_entries e WHERE e.active = 1
    UNION ALL
    SELECT 'course', id, json_extract(coalesce(local_json,base_json),'$.title')
    FROM course_instances WHERE NOT missing AND json_type(coalesce(local_json,base_json)) = 'object';
