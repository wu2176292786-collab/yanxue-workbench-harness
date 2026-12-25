"""Offline EXP-12 exercise for one confirmed pilot row and one accepted edit.

Requires quiescent, private copies, externally verified tenant/project ownership,
and both original HTTP save responses. Never merge unrelated rows or issue writes
to an application. This does not authorize a production rollback.
"""
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile


def _only_row(path):
    with closing(sqlite3.connect(Path(path).as_uri() + "?mode=ro", uri=True)) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("invalid pilot snapshot")
        row, = db.execute("SELECT project, revision, updatedAt, state FROM desks").fetchall()
        return row


def recover_pilot(before, after, output, tenant, previous, saved):
    project = previous["projectId"]
    if not re.fullmatch(r"t_[0-9a-f]{16}", tenant) or not re.fullmatch(r"p_[0-9a-zA-Z]{1,40}", project):
        raise ValueError("unknown identity")
    if saved["projectId"] != project or saved["revision"] != previous["revision"] + 1:
        raise ValueError("unexpected edit")
    if saved["updatedAt"] <= previous["updatedAt"]:
        raise ValueError("non-increasing timestamp")
    for source, key, receipt in [(before, project, previous), (after, tenant + ":" + project, saved)]:
        name, revision, timestamp, raw = _only_row(source)
        if ((name, revision, timestamp) != (key, receipt["revision"], receipt["updatedAt"])
                or json.loads(raw) != receipt["state"]):
            raise ValueError("receipt mismatch")
    expected = project, revision, timestamp, raw
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        staged = Path(work) / "desk.sqlite"
        with closing(sqlite3.connect(staged)) as db:
            db.execute("CREATE TABLE desks(project TEXT PRIMARY KEY, revision INTEGER NOT NULL, "
                       "updatedAt INTEGER NOT NULL, state TEXT NOT NULL) STRICT")
            db.execute("INSERT INTO desks VALUES(?,?,?,?)", expected)
            db.commit()
        staged.chmod(0o600)
        if _only_row(staged) != expected:
            raise ValueError("failed readback")
        if any(os.path.lexists(str(output) + suffix) for suffix in ("-wal", "-shm", "-journal")):
            raise FileExistsError("destination has database sidecars")
        os.link(staged, output)
