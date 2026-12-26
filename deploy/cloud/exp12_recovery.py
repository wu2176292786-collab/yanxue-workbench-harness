"""Offline EXP-12 exercise for the confirmed personal pilot desks.

Requires quiescent, private copies, externally verified tenant/project ownership,
and authenticated before/after readbacks or save responses. Never merge unrelated rows or issue writes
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


def _sidecars(path):
    return [path.with_name(path.name + suffix) for suffix in ("-wal", "-shm", "-journal")]


def _identity(path):
    if not path.is_file() or path.is_symlink() or any(map(os.path.lexists, _sidecars(path))):
        raise ValueError("expected a standalone offline snapshot")
    info = path.stat()
    if info.st_nlink != 1:
        raise ValueError("shared snapshot")
    return info.st_dev, info.st_ino, info.st_ctime_ns, info.st_size


def _open(path):
    # Read quiescent copies without creating any SQLite journals alongside them.
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True))


def _positive_integer(value):
    return type(value) is int and 0 < value <= 2**53 - 1


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _object(raw):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("ambiguous JSON")
        return result

    value = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(value, dict):
        raise ValueError("expected JSON object")
    return value


def _canonical(state):
    # Python equality aliases booleans to numbers, including in nested dicts.
    return json.dumps(state, sort_keys=True, allow_nan=False)


def _validate_task(task, tenant, receipt, output):
    status = task.get("status")
    if (status not in ("ready", "invalid", "rejected", "cancelled", "closed")
            or "waiting" in task or (status == "closed" and "lateAt" in task)
            or task.get("approvedBy", tenant) != tenant or task.get("receipt") != receipt):
        raise ValueError("unresolved or foreign paid task")
    if status == "cancelled":
        if "sent" in task:
            raise ValueError("cancelled quote already sent")
    elif not _positive_integer(task.get("sent")) or task.get("approvedBy") != tenant:
        raise ValueError("missing dispatch approval")
    if status in ("cancelled", "rejected"):
        if receipt is not None or any(k in task for k in ("actual", "evidence", "result")) or output is not None:
            raise ValueError("unexpected settlement")
        return
    cost = task.get("evidence")
    actual = task.get("actual")
    if (not _text(receipt) or not isinstance(cost, dict) or cost.get("receipt") != receipt
            or type(actual) not in (int, float) or not 0 < actual <= 2**53 - 1
            or type(cost.get("charge")) not in (int, float) or cost["charge"] != actual):
        raise ValueError("missing or inconsistent settlement")
    if status == "ready" and (not _text(task.get("result")) or not output):
        raise ValueError("missing paid result")


# Match inspectDesk in store.ts. An unexpected column would otherwise be left
# at its old value when copying updated desks into the previous release.
_DESK = "CREATE TABLE desks ( project TEXT PRIMARY KEY, revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL, state TEXT NOT NULL ) STRICT"
_PAID = {
    "desks": _DESK,
    "desk_paid": ("CREATE TABLE desk_paid ( id TEXT PRIMARY KEY,project TEXT NOT NULL,task TEXT NOT NULL,"
                  "topic TEXT NOT NULL, receipt TEXT UNIQUE,ref TEXT,output BLOB) STRICT"),
    "desk_reviews": ("CREATE TABLE desk_reviews ( seq INTEGER PRIMARY KEY, task TEXT NOT NULL,actor TEXT NOT NULL,"
                     "at INTEGER NOT NULL, action TEXT NOT NULL,ticket TEXT NOT NULL,reason TEXT NOT NULL,"
                     "record TEXT NOT NULL) STRICT"),
}
for _name, _operation in (("desk_reviews_immutable", "UPDATE"), ("desk_reviews_retain", "DELETE")):
    _PAID[_name] = (f"CREATE TRIGGER {_name} BEFORE {_operation} ON desk_reviews "
                    "BEGIN SELECT RAISE(ABORT,'immutable'); END")


# Match inspectDesk in store.ts: the direction cache is regenerable and predates
# this table on migrated pilot files, so absence is not a mismatch. Presence must
# match exactly. This recovery copies databases for the CURRENT tenant-mode release
# and keeps the table. A rollback targeting a pre-directions release (whose strict
# inspectDesk rejects any extra table) is a different operation: it must first DROP
# TABLE direction_cache — the cache is regenerable, so dropping costs nothing.
_DIRECTION = ("CREATE TABLE direction_cache ( project TEXT PRIMARY KEY, briefVersion TEXT NOT NULL,"
              " source TEXT NOT NULL, generatedAt INTEGER NOT NULL, payload TEXT NOT NULL ) STRICT")


def _snapshot(db, tenant, prefix, evidence):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("invalid pilot snapshot")
    schema = {name: " ".join(sql.split()) for name, sql in db.execute(
        "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL")}
    if schema.pop("direction_cache", _DIRECTION) != _DIRECTION:
        raise ValueError("unexpected desk schema")
    if schema not in ({"desks": _DESK}, _PAID):
        raise ValueError("unexpected desk schema")
    rows = {}
    for key, revision, timestamp, raw in db.execute("SELECT project, revision, updatedAt, state FROM desks"):
        project = key.removeprefix(prefix)
        receipt = evidence.get(project)
        if (key != prefix + project or not receipt or project in rows
                or (revision, timestamp) != (receipt["revision"], receipt["updatedAt"])
                or _canonical(_object(raw)) != _canonical(receipt["state"])):
            raise ValueError("receipt mismatch")
        rows[project] = (revision, timestamp, raw)
    if rows.keys() != evidence.keys():
        raise ValueError("missing desk")
    if schema.keys() == {"desks"}:
        return rows, None
    return rows, _ledger(db, tenant, prefix, rows)


def _ledger(db, tenant, prefix, rows):
    digest = sha256()
    receipts = {}
    for order, job, owner, raw, topic, receipt, ref, output in db.execute(
            "SELECT rowid,* FROM desk_paid ORDER BY rowid"):
        task = _object(raw)
        project = owner.removeprefix(prefix)
        if (owner != prefix + project or project not in rows or task.get("project") != project
                or not _text(job) or task.get("id") != job):
            raise ValueError("unresolved or foreign paid task")
        _validate_task(task, tenant, receipt, output)
        receipts[job] = receipt
        blob = sha256(output).hexdigest() if output is not None else None
        digest.update(json.dumps([order, job, project, raw, topic, receipt, ref, blob]).encode())
    for review in db.execute("SELECT * FROM desk_reviews ORDER BY seq"):
        _, job, _, at, action, _, _, raw = review
        record = _object(raw)
        cost = record.get("cost")
        if (not _positive_integer(at) or action not in ("close", "recheck")
                or record.get("status") != ("closed" if action == "close" else "ready")
                or not _text(receipts.get(job)) or not isinstance(cost, dict)
                or cost.get("receipt") != receipts[job] or type(cost.get("charge")) not in (int, float)
                or not 0 < cost["charge"] <= 2**53 - 1):
            raise ValueError("orphaned or inconsistent review")
        digest.update(json.dumps(review).encode())
    return digest.digest()


def _index(records):
    indexed = {}
    if not isinstance(records, list) or not records:
        raise ValueError("expected a nonempty list")
    for record in records:
        project = record.get("projectId") if isinstance(record, dict) else None
        if not _text(project) or not re.fullmatch(r"p_[0-9a-zA-Z]{1,40}", project) or project in indexed:
            raise ValueError("unknown or duplicate project")
        indexed[project] = record
    return indexed


def _evidence(records, tenant, single):
    indexed = _index(records)
    for r in indexed.values():
        if (not _positive_integer(r.get("revision")) or not _positive_integer(r.get("updatedAt"))
                or not isinstance(r.get("state"), dict)):
            raise ValueError("invalid readback")
        if not single or "access" in r:
            access = r.get("access")
            if not isinstance(access, dict) or access.get("actorId") != tenant or access.get("role") != "owner":
                raise ValueError("not the pilot owner")
    return indexed


def recover_pilot(before, after, output, tenant, previous, saved, *, owners=None):
    """Publish a fresh old-key copy. Caller authenticates the responses and
    verifies the same personal project owners at both capture points. Never
    derive the evidence from the two SQLite files under comparison.
    """
    if not _text(tenant) or not re.fullmatch(r"t_[0-9a-f]{16}", tenant):
        raise ValueError("unknown tenant")
    # Preserve the narrower T03 exercise: two receipts for one accepted save.
    single = owners is None and isinstance(previous, dict) and isinstance(saved, dict)
    old = _evidence([previous] if single else previous, tenant, single)
    new = _evidence([saved] if single else saved, tenant, single)
    if old.keys() != new.keys():
        raise ValueError("unexpected project change")
    if single:
        if saved["revision"] != previous["revision"] + 1:
            raise ValueError("unexpected edit")
    else:
        expected = _index(owners)
        if expected.keys() != old.keys() or any(
                p.get("tenantId") != tenant or p.get("workspaceId") is not None or p.get("userId") is not None
                for p in expected.values()):
            raise ValueError("unexpected owner")

    if len(old) == 3:
        raise ValueError("three desks require recover_t04 with independent payment and download evidence")
    inputs = (before, after)
    identities = tuple(map(_identity, inputs))
    with _open(before) as source, _open(after) as current:
        prior = _snapshot(source, tenant, "", old)
        latest = _snapshot(current, tenant, tenant + ":", new)
        _publish(source, inputs, identities, output, tenant, prior, latest, new)


def _publish(source, inputs, identities, output, tenant, before, after, new):
    if output.resolve() in [p.resolve() for path in inputs for p in _sidecars(path)]:
        raise ValueError("destination conflicts with a source sidecar")
    original, ledger = before
    latest, changed = after
    if ledger != changed:
        raise ValueError("paid history changed, keep both snapshots")
    edits = []
    for project, (revision, timestamp, raw) in latest.items():
        prior = original[project]
        if prior == (revision, timestamp, raw):
            continue
        if revision <= prior[0] or timestamp <= prior[1]:
            raise ValueError("unexpected change to desk history")
        edits.append((revision, timestamp, raw, project))
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        staged = Path(work) / "desk.sqlite"
        with closing(sqlite3.connect(staged)) as db:
            source.backup(db)
            # 方向缓存随备份一并保留：它按原键归属、可再生成，本恢复面向当前租户版发布，
            # 其 schema 校验认识此表。回退到方向生成之前的发布是另一种操作，须先删表（见文件头）。
            db.executemany("UPDATE desks SET revision=?, updatedAt=?, state=? WHERE project=?", edits)
            db.commit()
        staged.chmod(0o600)
        _identity(staged)
        with _open(staged) as db:
            if _snapshot(db, tenant, "", new) != (latest, ledger):
                raise ValueError("failed readback")
        if identities != tuple(map(_identity, inputs)):
            raise ValueError("source changed during recovery")
        if any(map(os.path.lexists, _sidecars(output))):
            raise FileExistsError("destination has database sidecars")
        os.link(staged, output)


# Mirror paid.ts view(). Only these task fields are private. Label and freshness
# are derived from the live desk and can change after a legitimate edit.
_PRIVATE = {"batch", "fingerprint", "receipt", "project", "source", "evidence",
            "approvedBy", "waiting", "invalidOutput"}
_DISPLAY = {"label", "stale", "expired"}


_T04_SETTLEMENTS = 5


def _pin(tenant, projects, ledger):
    payload = ["exp12-t04-v1", tenant, sorted(projects), ledger.hex()]
    return sha256(_canonical(payload).encode()).hexdigest()


def t04_baseline(db, tenant):
    """Measure a private read-only old-key snapshot, never authorize it here.

    Compare with the separately approved fingerprint *before* migration.
    This measurement contains no desk state and cannot replace HTTP evidence.
    """
    if not _text(tenant) or not re.fullmatch(r"t_[0-9a-f]{16}", tenant):
        raise ValueError("unknown tenant")
    projects = {row[0] for row in db.execute("SELECT project FROM desks")}
    if (len(projects) != 3 or any(not re.fullmatch(r"p_[0-9a-zA-Z]{1,40}", pid) for pid in projects)
            or db.execute("SELECT 1 FROM desk_reviews LIMIT 1").fetchone()):
        raise ValueError("unexpected T04 scope")
    tasks = [_object(raw) for raw, in db.execute("SELECT task FROM desk_paid")]
    if (len(tasks) != _T04_SETTLEMENTS or any(t.get("status") != "ready" for t in tasks)
            or len({t.get("result") for t in tasks}) != _T04_SETTLEMENTS):
        raise ValueError("expected five settled tasks")
    return _pin(tenant, projects, _ledger(db, tenant, "", projects))


def _t04_snapshot(db, tenant, prefix, reads):
    if not isinstance(reads, list) or len(reads) != 3:
        raise ValueError("expected three independent reads")
    docs = _evidence([r["desk"] for r in reads], tenant, False)
    snapshot = _snapshot(db, tenant, prefix, docs)
    if snapshot[1] is None or db.execute("SELECT 1 FROM desk_reviews LIMIT 1").fetchone():
        raise ValueError("expected paid schema without reviews")
    projects, observed, results = {}, {}, set()
    for read in reads:
        project, desk = read["project"], read["desk"]
        pid = desk["projectId"]
        if (project["projectId"] != pid or project["tenantId"] != tenant or not _text(project["name"])
                or project["status"] != "active" or project["userId"] is not None
                or project["workspaceId"] is not None):
            raise ValueError("unexpected project owner")
        projects[pid] = _canonical(project)
        history, downloads = desk["paid"]["history"], read["downloads"]
        if not isinstance(history, list) or not isinstance(downloads, dict) or len(history) != len(downloads):
            raise ValueError("missing results")
        for job in history:
            key, result = job["id"], job["result"]
            if (not _text(key) or key in observed or not _text(result) or result in results
                    or job["status"] != "ready" or not _text(job["item"])
                    or not _positive_integer(job["version"]) or job["mode"] not in ("text", "base", "edit")
                    or not _positive_integer(job["created"]) or not _positive_integer(job["sent"])):
                raise ValueError("unexpected paid history")
            results.add(result)
            stable = {k: v for k, v in job.items() if k not in _DISPLAY}
            observed[key] = (pid, _canonical(stable), downloads[result])
    if len(observed) != _T04_SETTLEMENTS:
        raise ValueError("expected five settled tasks")
    for raw, output in db.execute("SELECT task,output FROM desk_paid"):
        task = _object(raw)
        public = {k: v for k, v in task.items() if k not in _PRIVATE}
        if (task["status"] != "ready" or observed.pop(task["id"], None) !=
                (task["project"], _canonical(public), sha256(output).hexdigest())):
            raise ValueError("settlement or result mismatch")
    if observed:
        raise ValueError("extra result")
    return snapshot, projects, docs


def _t04_pair(source, target, tenant, previous, current, baseline):
    if not _text(tenant) or not re.fullmatch(r"t_[0-9a-f]{16}", tenant):
        raise ValueError("unknown tenant")
    try:
        prior, projects, _ = _t04_snapshot(source, tenant, "", previous)
        latest, owners, saved = _t04_snapshot(target, tenant, tenant + ":", current)
    except (KeyError, TypeError, AttributeError) as exc:
        raise ValueError("incomplete T04 evidence") from exc
    if not isinstance(baseline, str) or _pin(tenant, projects, prior[1]) != baseline:
        raise ValueError("T04 settlement baseline changed")
    if projects != owners or prior[1] != latest[1]:
        raise ValueError("project or payment history changed")
    return prior, latest, saved


def verify_stopped_migration(before, after, tenant, previous, current, *, baseline):
    """Caller authenticates both sets of reads and checks all HTTP statuses."""
    paths = (before, after)
    identities = tuple(map(_identity, paths))
    with _open(before) as source, _open(after) as target:
        prior, latest, _ = _t04_pair(source, target, tenant, previous, current, baseline)
        if prior != latest:
            raise ValueError("migration changed a desk or ledger")
    if identities != tuple(map(_identity, paths)):
        raise ValueError("snapshot changed during verification")


def recover_t04(before, after, output, tenant, previous, current, *, baseline):
    """Use the approved pre-cutover snapshot and fresh authenticated reads.

    Each read must contain project, desk and per-result download SHA-256s.
    The caller verifies HTTP status and identity, then independently reopens
    the recovered copy and repeats the reads before considering any restart.
    """
    paths = (before, after)
    identities = tuple(map(_identity, paths))
    with _open(before) as source, _open(after) as target:
        prior, latest, saved = _t04_pair(source, target, tenant, previous, current, baseline)
        _publish(source, paths, identities, output, tenant, prior, latest, saved)
