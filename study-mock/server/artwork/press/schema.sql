PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=3000;
PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, project TEXT NOT NULL, item TEXT NOT NULL,
  context TEXT NOT NULL, fingerprint TEXT NOT NULL, created INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','running','ready','failed','cancelled')),
  updated INTEGER NOT NULL, progress INTEGER NOT NULL DEFAULT 0, error TEXT,
  spec TEXT NOT NULL, source BLOB, outlines TEXT, result TEXT
);
CREATE INDEX IF NOT EXISTS press_owner ON jobs(owner,project,item,created DESC);
CREATE INDEX IF NOT EXISTS press_queue ON jobs(state,created);
CREATE TABLE IF NOT EXISTS worker(id INTEGER PRIMARY KEY, heartbeat INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dual_worker(id INTEGER PRIMARY KEY, heartbeat INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS desk_worker(id INTEGER PRIMARY KEY, heartbeat INTEGER NOT NULL);
