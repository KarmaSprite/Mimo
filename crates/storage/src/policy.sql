CREATE TABLE ai_policy (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1),
    mode TEXT NOT NULL DEFAULT 'local' CHECK (mode IN ('local','manual','hybrid')),
    daily_limit INTEGER NOT NULL DEFAULT 0,
    follow INTEGER NOT NULL DEFAULT 0,
    auto_add INTEGER NOT NULL DEFAULT 0,
    epoch INTEGER NOT NULL DEFAULT 0
);
INSERT INTO ai_policy(singleton) VALUES(1);
CREATE TABLE ai_calls (
    action_id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    category TEXT NOT NULL,
    route TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    elapsed_ms INTEGER,
    result TEXT NOT NULL
);
CREATE INDEX calls_by_day ON ai_calls(day);
ALTER TABLE notes ADD COLUMN selected INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notes ADD COLUMN reference_day TEXT;
