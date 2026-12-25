"""Offline EXP-12 exercise for one confirmed pilot row and one accepted edit.

Requires quiescent, private copies, externally verified tenant/project ownership,
and both original HTTP save responses. Never merge unrelated rows or issue writes
to an application. This does not authorize a production rollback.
"""
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile


def _open(path):
    if not path.is_file() or path.is_symlink() or any(
            os.path.lexists(str(path) + suffix) for suffix in ("-wal", "-shm", "-journal")):
        raise ValueError("expected a standalone offline snapshot")
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True))


def _snapshot(db, key, tenant, project):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("invalid pilot snapshot")
    schema = dict(db.execute("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL"))
    row, = db.execute("SELECT project, revision, updatedAt, state FROM desks").fetchall()
    if row[0] != key:
        raise ValueError("unexpected project")
    if schema.keys() == {"desks"}:
        return row, None
    if schema.keys() != {"desks", "desk_paid", "desk_reviews", "desk_reviews_immutable", "desk_reviews_retain"}:
        raise ValueError("unexpected desk schema")
    for trigger, operation in (("immutable", "UPDATE"), ("retain", "DELETE")):
        name = "desk_reviews_" + trigger
        expected = (f"CREATE TRIGGER {name} BEFORE {operation} ON desk_reviews "
                    "BEGIN SELECT RAISE(ABORT,'immutable'); END")
        if " ".join(schema[name].split()) != expected:
            raise ValueError("unexpected review protection")
    digest = sha256()
    ids = set()
    for order, job, owner, raw, topic, receipt, ref, output in db.execute(
            "SELECT rowid,* FROM desk_paid ORDER BY rowid"):
        task = json.loads(raw)
        if (owner != key or task["project"] != project or task["id"] != job
                or task.get("approvedBy", tenant) != tenant or task.get("receipt") != receipt
                or task.get("status") not in {"ready", "invalid", "rejected", "cancelled", "closed"}
                or task.get("waiting") or (task["status"] == "closed" and task.get("lateAt"))):
            raise ValueError("unresolved or foreign paid task")
        ids.add(job)
        blob = sha256(output).hexdigest() if output is not None else None
        digest.update(json.dumps([order, job, raw, topic, receipt, ref, blob]).encode())
    for review in db.execute("SELECT * FROM desk_reviews ORDER BY seq"):
        if review[1] not in ids:
            raise ValueError("orphaned review")
        digest.update(json.dumps(review).encode())
    return row, (schema, digest.digest())


def recover_pilot(before, after, output, tenant, previous, saved):
    project = previous["projectId"]
    if not re.fullmatch(r"t_[0-9a-f]{16}", tenant) or not re.fullmatch(r"p_[0-9a-zA-Z]{1,40}", project):
        raise ValueError("unknown identity")
    if saved["projectId"] != project or saved["revision"] != previous["revision"] + 1:
        raise ValueError("unexpected edit")
    if saved["updatedAt"] <= previous["updatedAt"]:
        raise ValueError("non-increasing timestamp")
    history = []
    for source, key, receipt in [(before, project, previous), (after, tenant + ":" + project, saved)]:
        with _open(source) as db:
            record, ledger = _snapshot(db, key, tenant, project)
            history.append(ledger)
        name, revision, timestamp, raw = record
        if ((name, revision, timestamp) != (key, receipt["revision"], receipt["updatedAt"])
                or json.loads(raw) != receipt["state"]):
            raise ValueError("receipt mismatch")
    if history[0] != history[1]:
        raise ValueError("paid history changed, keep both snapshots")
    expected = project, revision, timestamp, raw
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        staged = Path(work) / "desk.sqlite"
        with _open(before) as source, closing(sqlite3.connect(staged)) as db:
            source.backup(db)
            db.execute("UPDATE desks SET revision=?, updatedAt=?, state=? WHERE project=?",
                       (revision, timestamp, raw, project))
            db.commit()
        staged.chmod(0o600)
        with _open(staged) as db:
            if _snapshot(db, project, tenant, project) != (expected, history[0]):
                raise ValueError("failed readback")
        if any(os.path.lexists(str(output) + suffix) for suffix in ("-wal", "-shm", "-journal")):
            raise FileExistsError("destination has database sidecars")
        os.link(staged, output)
