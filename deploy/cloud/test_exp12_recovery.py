"""Synthetic EXP-12 cutover checks. No daemon, network or deployment configuration."""
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from exp12_recovery import recover_pilot, recover_t04, t04_baseline
from hashlib import sha256


class Recovery(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name)
        self.before, self.after, self.out = (root / item for item in ("old", "new", "recovered"))
        self.tenant = "t_aaaaaaaaaaaaaaaa"
        self.project = "p_Example"
        self.first = (self.project, 4, 200, '{"title":"最后确认","layout":"grid"}')
        self.last = (self.project, 5, 300, '{"title":"新增修改","layout":"grid"}')
        for path, key, data in [(self.before, self.project, self.first),
                                (self.after, self.tenant + ":" + self.project, self.last)]:
            db = sqlite3.connect(path)
            db.execute("CREATE TABLE desks ( project TEXT PRIMARY KEY, revision INTEGER NOT NULL, "
                       "updatedAt INTEGER NOT NULL, state TEXT NOT NULL ) STRICT")
            db.execute("INSERT INTO desks VALUES(?,?,?,?)", (key, *data[1:]))
            db.commit()
            db.close()

    def restore(self):
        recover_pilot(self.before, self.after, self.out, self.tenant,
                      self.receipt(self.first), self.receipt(self.last))

    def migrate_projects(self, extra=(), extra_bills=()):
        self.after.unlink()
        self.add_paid_history(source_only=True)
        other = ("p_B", 1, 210, '{"layout":"list","items":[]}')
        projects = (self.first, other, *extra)
        self.owners = [dict(projectId=row[0], tenantId=self.tenant) for row in projects]
        self.prev = [dict(self.receipt(row), access=dict(actorId=self.tenant, role="owner"))
                     for row in projects]
        self.saved = [*self.prev[1:], dict(self.receipt(self.last), access=self.prev[0]["access"])]
        root = self.before.parent
        with closing(sqlite3.connect(self.before)) as db, db:
            db.executemany("INSERT INTO desks VALUES(?,?,?,?)", projects[1:])
            for i, project in enumerate((other[0], projects[-1][0] if extra else self.project, *extra_bills), 2):
                cost = dict(receipt=f"fixture-{i}", charge=0.0144)
                task = dict(id=f"job-{i}", project=project, status="ready", approvedBy=self.tenant,
                            created=90, item=f"item-{i}", version=1, mode="text",
                            sent=120, result=f"result-{i}", receipt=cost["receipt"], evidence=cost, actual=0.0144)
                db.execute("INSERT INTO desk_paid VALUES(?,?,?,'海河',?,NULL,?)",
                           (task["id"], project, json.dumps(task), task["receipt"], f"text-{i}".encode()))
            self.paid = db.execute("SELECT rowid,* FROM desk_paid ORDER BY rowid").fetchall()
        (root / "projects.jsonl").write_text("".join(
            json.dumps(dict(kind="create", projectId=o["projectId"], record=o)) + "\n" for o in self.owners))
        script = Path(__file__).resolve().parents[2] / "study-mock/server/src/studio/desk/migrate.mjs"
        result = subprocess.run(["node", script, self.before, self.after], capture_output=True,
                                env=dict(YX_DATA_DIR=str(root), YX_DESK_PILOT_TENANT=self.tenant,
                                         PATH=os.environ["PATH"]))
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual((report["count"], report["paid"], report["reviews"]), (len(projects), 3 + len(extra_bills), 0))
        with closing(sqlite3.connect(self.after)) as db, db:
            db.execute("UPDATE desks SET revision=?,updatedAt=?,state=? WHERE project=?",
                       (*self.last[1:], self.tenant + ":" + self.project))
        return other

    def restore_projects(self):
        recover_pilot(self.before, self.after, self.out, self.tenant, self.prev, self.saved, owners=self.owners)

    def test_two_project_migration_and_first_edit_preserve_each_result_in_original_order(self):
        other = self.migrate_projects()
        sources = (self.before.read_bytes(), self.after.read_bytes())
        self.restore_projects()
        with closing(sqlite3.connect(self.out)) as db:
            self.assertEqual(db.execute("SELECT * FROM desks ORDER BY rowid").fetchall(), [self.last, other])
            self.assertEqual(db.execute("SELECT rowid,* FROM desk_paid ORDER BY rowid").fetchall(), self.paid)
            self.assertEqual(db.execute("SELECT * FROM desk_reviews").fetchall(), [])
        self.assertEqual(sources, (self.before.read_bytes(), self.after.read_bytes()))
        self.assertEqual(self.out.stat().st_mode & 0o777, 0o600)

    def test_three_project_cutover_requires_each_owner_and_both_sets_of_receipts(self):
        third = ("p_C", 2, 260, '{"layout":"grid","items":[]}')
        other = self.migrate_projects(extra=(third,), extra_bills=(self.project, self.project))
        with closing(sqlite3.connect(self.before)) as db:
            baseline = t04_baseline(db, self.tenant)
        before = self.before.read_bytes(), self.after.read_bytes()
        def reads(records):
            proof = {}
            for i, project in enumerate((self.project, other[0], third[0]), 1):
                result = "file" if i == 1 else f"result-{i}"
                output = b"image" if i == 1 else f"text-{i}".encode()
                task = dict(id="job" if i == 1 else f"job-{i}", item=f"item-{i}", version=1,
                            status="ready", mode="base" if i == 1 else "text", result=result,
                            created=90, sent=100 if i == 1 else 120, actual=10 if i == 1 else 0.0144)
                owner = dict(projectId=project, tenantId=self.tenant, status="active", name=f"稿件{i}",
                             userId=None, workspaceId=None)
                proof[project] = dict(project=owner, downloads={result: sha256(output).hexdigest()},
                                      desk=dict(next(r for r in records if r["projectId"] == project),
                                                paid=dict(history=[task])))
            for i in (4, 5):
                proof[self.project]["desk"]["paid"]["history"].append(
                    dict(id=f"job-{i}", item=f"item-{i}", version=1, status="ready", mode="text",
                         result=f"result-{i}", created=90, sent=120, actual=0.0144))
                proof[self.project]["downloads"][f"result-{i}"] = sha256(f"text-{i}".encode()).hexdigest()
            return list(proof.values())

        previous, current = reads(self.prev), reads(self.saved)
        def restore():
            recover_t04(self.before, self.after, self.out, self.tenant, previous, current, baseline=baseline)

        with self.assertRaisesRegex(ValueError, "recover_t04"):
            self.restore_projects()
        for group in (previous, current):
            for record in group:
                for obj, field in [(record, "project"), (record, "desk"), (record, "downloads"),
                                   (record["desk"]["paid"], "history")]:
                    value = obj.pop(field)
                    with self.assertRaises(ValueError):
                        restore()
                    obj[field] = value
                    self.assertFalse(self.out.exists())
        current.reverse()
        restore()
        with closing(sqlite3.connect(self.out)) as db:
            self.assertEqual(db.execute("SELECT * FROM desks ORDER BY rowid").fetchall(),
                             [self.last, other, third])
            self.assertEqual(db.execute("SELECT rowid,* FROM desk_paid ORDER BY rowid").fetchall(), self.paid)
        self.assertEqual(before, (self.before.read_bytes(), self.after.read_bytes()))

    def test_t04_baseline_rejects_three_four_six_or_duplicate_results(self):
        for count in (3, 4, 6, 5):
            fixture = Recovery()
            fixture.setUp()
            self.addCleanup(fixture.doCleanups)
            fixture.migrate_projects(extra=(("p_C", 2, 260, '{"items":[]}'),),
                                     extra_bills=(fixture.project,) * (count - 3))
            with closing(sqlite3.connect(fixture.before)) as db:
                if count == 5:
                    db.execute("UPDATE desk_paid SET task=json_set(task,'$.result','file') WHERE id='job-5'")
                with self.assertRaises(ValueError):
                    t04_baseline(db, fixture.tenant)

    def test_three_desk_legacy_entry_cannot_bypass_payment_proof(self):
        self.migrate_projects(extra=(("p_C", 2, 260, '{"layout":"grid","items":[]}'),))
        for path in (self.before, self.after):
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("DELETE FROM desk_paid WHERE id='job-3'")
        with self.assertRaises(ValueError):
            self.restore_projects()
        self.assertFalse(self.out.exists())

    def test_two_independent_edits_and_later_revisions_survive(self):
        self.migrate_projects()
        second = ("p_B", 3, 400, '{"layout":"grid","items":[{"versions":[1,2]}]}')
        with closing(sqlite3.connect(self.after)) as db, db:
            db.execute("UPDATE desks SET revision=?,updatedAt=?,state=? WHERE project=?",
                       (*second[1:], self.tenant + ":p_B"))
        self.saved[0] = dict(self.receipt(second), access=self.prev[1]["access"])
        self.restore_projects()
        with closing(sqlite3.connect(self.out)) as db:
            self.assertEqual(db.execute("SELECT * FROM desks ORDER BY rowid").fetchall(), [self.last, second])
            self.assertEqual(db.execute("SELECT rowid,* FROM desk_paid ORDER BY rowid").fetchall(), self.paid)

    def test_evidence_requires_all_projects_personal_owners_and_authenticated_readbacks(self):
        self.migrate_projects()
        a, b = self.owners
        second, first = self.saved
        for owners, post in (
            (None, self.saved), ([a], self.saved), ([a, a], self.saved),
            ([a, dict(b, tenantId="t_bbbbbbbbbbbbbbbb")], self.saved),
            ([a, dict(b, workspaceId="shared")], self.saved),
            ([a, dict(b, userId="another")], self.saved),
            (self.owners, [first]), (self.owners, [first, first]),
            (self.owners, [second, self.receipt(self.last)]),
            (self.owners, [dict(second, access=dict(role="owner", actorId="another")), first]),
            (self.owners, [dict(second, state={}), first]),
        ):
            with self.subTest(owners=owners, post=post):
                with self.assertRaises(ValueError):
                    recover_pilot(self.before, self.after, self.out, self.tenant, self.prev, post, owners=owners)
                self.assertFalse(self.out.exists())

    @staticmethod
    def receipt(row):
        return dict(projectId=row[0], revision=row[1], updatedAt=row[2], state=json.loads(row[3]))

    def test_restore_exact_accepted_edit_without_replaying_or_overwriting(self):
        sources = (self.before.read_bytes(), self.after.read_bytes())
        self.restore()
        db = sqlite3.connect(self.out)
        self.assertEqual(db.execute("SELECT * FROM desks").fetchall(), [self.last])
        db.close()
        self.assertEqual(sources, (self.before.read_bytes(), self.after.read_bytes()))
        with self.assertRaises(FileExistsError):
            self.restore()

    def add_paid_history(self, source_only=False):
        for path, key in [(self.before, self.project), (self.after, self.tenant + ":" + self.project)]:
            if source_only and path == self.after:
                continue
            db = sqlite3.connect(path)
            db.executescript("""
                CREATE TABLE desk_paid (
                    id TEXT PRIMARY KEY,project TEXT NOT NULL,task TEXT NOT NULL,topic TEXT NOT NULL,
                    receipt TEXT UNIQUE,ref TEXT,output BLOB) STRICT;
                CREATE TABLE desk_reviews (
                    seq INTEGER PRIMARY KEY, task TEXT NOT NULL,actor TEXT NOT NULL,at INTEGER NOT NULL,
                    action TEXT NOT NULL,ticket TEXT NOT NULL,reason TEXT NOT NULL,record TEXT NOT NULL) STRICT;
                CREATE TRIGGER desk_reviews_immutable BEFORE UPDATE ON desk_reviews BEGIN SELECT RAISE(ABORT,'immutable'); END;
                CREATE TRIGGER desk_reviews_retain BEFORE DELETE ON desk_reviews BEGIN SELECT RAISE(ABORT,'immutable'); END;
            """)
            cost = dict(receipt="fixture-1", charge=10)
            task = dict(id="job", project=self.project, status="ready", approvedBy=self.tenant,
                        created=90, item="item-1", version=1, mode="base",
                        sent=100, result="file", receipt=cost["receipt"], evidence=cost, actual=10)
            db.execute("INSERT INTO desk_paid VALUES(?,?,?,'海河',?,NULL,?)",
                       ("job", key, json.dumps(task), cost["receipt"], b"image"))
            if not source_only:
                db.execute("INSERT INTO desk_reviews VALUES(1,'job','admin',150,'recheck','FIN-1','已复核',?)",
                           (json.dumps(dict(status="ready", cost=cost)),))
            db.commit()
            db.close()

    def test_paid_history_and_immutable_review_survive_rollback(self):
        self.add_paid_history()
        self.restore()
        db = sqlite3.connect(self.out)
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT * FROM desks").fetchall(), [self.last])
        self.assertEqual(db.execute("SELECT project, receipt, output FROM desk_paid").fetchall(),
                         [(self.project, "fixture-1", b"image")])
        self.assertEqual(db.execute("SELECT ticket FROM desk_reviews").fetchall(), [("FIN-1",)])
        for sql in ["DELETE FROM desk_reviews", "UPDATE desk_reviews SET actor='another'"]:
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute(sql)

    def test_unapproved_cancelled_quote_remains_cancelled(self):
        self.add_paid_history()
        raw = json.dumps(dict(id="quote", project=self.project, status="cancelled"))
        for path, key in ((self.before, self.project), (self.after, self.tenant + ":" + self.project)):
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("INSERT INTO desk_paid VALUES('quote',?,?,'海河',NULL,NULL,NULL)", (key, raw))
        self.restore()
        with closing(sqlite3.connect(self.out)) as db:
            self.assertEqual(db.execute("SELECT task,receipt FROM desk_paid WHERE id='quote'").fetchall(),
                             [(raw, None)])

    def test_matching_readback_cannot_authorize_a_rewrite_without_new_version_and_time(self):
        self.migrate_projects()
        for revision, updated_at in ((1, 211), (2, 210), (2, 209)):
            with self.subTest(revision=revision, updated_at=updated_at):
                with closing(sqlite3.connect(self.after)) as db, db:
                    db.execute("UPDATE desks SET revision=?,updatedAt=?,state='{}' WHERE project=?",
                               (revision, updated_at, self.tenant + ":p_B"))
                self.saved[0] = dict(self.saved[0], revision=revision, updatedAt=updated_at, state={})
                with self.assertRaises(ValueError):
                    self.restore_projects()
                self.assertFalse(self.out.exists())

    def test_identically_incomplete_or_mistyped_ledgers_are_not_evidence(self):
        self.add_paid_history()
        for change in (
            "task=json_remove(task,'$.approvedBy')",
            "task=json_remove(task,'$.receipt','$.evidence','$.actual'),receipt=NULL",
            "task=json_set(task,'$.evidence.receipt','different')",
            "task=json_set(task,'$.evidence.charge',11)",
            "task=json_set(task,'$.sent',json('true'))",
            "task=json_set(task,'$.actual','10','$.evidence.charge','10')",
            "task=json_set(task,'$.actual',1,'$.evidence.charge',json('true'))",
            "task=json_set(task,'$.status','unknown')",
            "task=json_set(task,'$.waiting','result')",
            "task=json_remove(task,'$.result')",
            "output=x''",
        ):
            with self.subTest(change=change):
                originals = {path: path.read_bytes() for path in (self.before, self.after)}
                for path in originals:
                    with closing(sqlite3.connect(path)) as db, db:
                        db.execute("UPDATE desk_paid SET " + change)
                try:
                    with self.assertRaises(ValueError):
                        self.restore()
                    self.assertFalse(self.out.exists())
                finally:
                    for path, data in originals.items():
                        path.write_bytes(data)
                    self.out.unlink(missing_ok=True)

    def test_new_paid_result_or_missing_protection_prevents_rollback(self):
        self.add_paid_history()
        db = sqlite3.connect(self.after)
        self.addCleanup(db.close)
        db.execute("UPDATE desk_paid SET output=?", (b"changed",))
        db.commit()
        with self.assertRaises(ValueError):
            self.restore()
        self.assertFalse(self.out.exists())
        db.execute("UPDATE desk_paid SET output=?", (b"image",))
        db.execute("DROP TRIGGER desk_reviews_retain")
        db.commit()
        with self.assertRaises(ValueError):
            self.restore()
        self.assertFalse(self.out.exists())

    def test_same_unexpected_schema_on_both_sides_is_not_a_verified_copy(self):
        for path in (self.before, self.after):
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("ALTER TABLE desks ADD COLUMN unknown TEXT")
        with self.assertRaises(ValueError):
            self.restore()
        self.assertFalse(self.out.exists())

    def test_review_cannot_reference_another_receipt_even_if_both_copies_match(self):
        self.add_paid_history()
        for path in (self.before, self.after):
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("INSERT INTO desk_reviews VALUES(2,'job','admin',160,'recheck','FIN-2','已复核',?)",
                           (json.dumps(dict(status="ready", cost=dict(receipt="foreign", charge=10))),))
        with self.assertRaises(ValueError):
            self.restore()
        self.assertFalse(self.out.exists())

    def test_stale_destination_sidecar_keeps_recovery_closed(self):
        sidecar = Path(str(self.out) + "-wal")
        sidecar.write_bytes(b"retained")
        with self.assertRaises(FileExistsError):
            self.restore()
        self.assertFalse(self.out.exists())
        self.assertEqual(sidecar.read_bytes(), b"retained")

    def test_destination_cannot_be_a_source_sidecar(self):
        self.out = Path(str(self.after) + "-journal")
        with self.assertRaises(ValueError):
            self.restore()
        self.assertFalse(self.out.exists())

    def test_offline_copies_require_exclusive_files_without_sidecars(self):
        alias = self.before.with_name("alias")
        os.link(self.before, alias)
        with self.assertRaises(ValueError):
            self.restore()
        alias.unlink()
        Path(str(self.after) + "-wal").touch()
        with self.assertRaises(ValueError):
            self.restore()
        self.assertFalse(self.out.exists())

    def test_reject_foreign_tenant_and_unacknowledged_changes(self):
        original = self.tenant
        self.tenant = "t_bbbbbbbbbbbbbbbb"
        with self.assertRaises(ValueError):
            self.restore()
        self.tenant = original
        self.last = (*self.last[:3], '{"title":"stale"}')
        with self.assertRaises(ValueError):
            self.restore()
        self.assertFalse(self.out.exists())

    def test_readback_requires_typed_revision_time_and_exact_nested_json(self):
        for raw, receipt in (
            ('{"item":[{"flag":1}]}', dict(state={"item": [{"flag": True}]})),
            ('{"layout":"a","layout":"b"}', dict(state={"layout": "b"})),
            ('[]', dict(state=[])),
            (self.last[3], dict(updatedAt=300.0)),
            (self.last[3], dict(revision=5.0)),
        ):
            with self.subTest(raw=raw, receipt=receipt):
                with closing(sqlite3.connect(self.after)) as db, db:
                    db.execute("UPDATE desks SET state=?", (raw,))
                with self.assertRaises(ValueError):
                    recover_pilot(self.before, self.after, self.out, self.tenant,
                                  self.receipt(self.first), dict(self.receipt(self.last), **receipt))
                self.assertFalse(self.out.exists())


if __name__ == "__main__":
    unittest.main()
