-- The trigger and the CAS update commit together, including direct A5 saves.
CREATE TABLE project_planning_history (
  project_id TEXT NOT NULL REFERENCES project_planning(project_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  doc JSONB NOT NULL,
  PRIMARY KEY (project_id, revision)
);
CREATE FUNCTION capture_planning_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_planning_history(project_id, revision, doc)
    VALUES (NEW.project_id, NEW.revision, NEW.doc);
  RETURN NEW;
END;
$$;
CREATE TRIGGER planning_snapshot AFTER INSERT OR UPDATE OF revision ON project_planning
  FOR EACH ROW EXECUTE FUNCTION capture_planning_revision();
INSERT INTO project_planning_history SELECT project_id, revision, doc FROM project_planning;
