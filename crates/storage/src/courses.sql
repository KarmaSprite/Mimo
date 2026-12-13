CREATE TABLE course_instances (
    id TEXT PRIMARY KEY NOT NULL,
    rev INTEGER NOT NULL CHECK (rev >= 1),
    base_json TEXT NOT NULL,
    local_json TEXT,
    review INTEGER NOT NULL DEFAULT 0,
    missing INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE course_undo (
    id TEXT PRIMARY KEY NOT NULL,
    instance_id TEXT NOT NULL REFERENCES course_instances(id),
    result_rev INTEGER NOT NULL,
    result_version INTEGER NOT NULL,
    before_json TEXT
);
CREATE TRIGGER course_plan_insert AFTER INSERT ON course_instances BEGIN
  UPDATE plan_state SET version = version + 1;
END;
CREATE TRIGGER course_plan_update AFTER UPDATE ON course_instances BEGIN
  UPDATE plan_state SET version = version + 1;
END;
CREATE TRIGGER course_plan_delete AFTER DELETE ON course_instances BEGIN
  UPDATE plan_state SET version = version + 1;
END;
