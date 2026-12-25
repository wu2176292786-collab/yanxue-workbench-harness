-- 独立于 project_planning_history，只保留当前未完成内容。
CREATE TABLE IF NOT EXISTS course_drafts (
  project_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  task_id TEXT PRIMARY KEY,
  draft JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS course_drafts_project ON course_drafts(project_id, scope, owner_id);
