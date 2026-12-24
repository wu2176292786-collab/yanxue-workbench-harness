-- Only successful course saves have a receipt. Delete with the planning history.
CREATE TABLE planning_course_receipts (
  project_id TEXT NOT NULL REFERENCES project_planning(project_id) ON DELETE CASCADE,
  batch TEXT NOT NULL,
  receipt JSONB NOT NULL,
  PRIMARY KEY (project_id, batch)
);
