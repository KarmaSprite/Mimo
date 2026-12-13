ALTER TABLE notes ADD COLUMN agenda_rank INTEGER CHECK (agenda_rank >= 0);
ALTER TABLE notes ADD COLUMN agenda_goal_day TEXT;
ALTER TABLE notes ADD COLUMN agenda_done INTEGER NOT NULL DEFAULT 0 CHECK (agenda_done IN (0, 1));
