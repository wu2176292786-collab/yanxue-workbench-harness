"""Synthetic EXP-12 cutover checks. No daemon, network or deployment configuration."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from exp12_recovery import recover_pilot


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
            db.execute("CREATE TABLE desks(project TEXT PRIMARY KEY, revision INTEGER NOT NULL, "
                       "updatedAt INTEGER NOT NULL, state TEXT NOT NULL) STRICT")
            db.execute("INSERT INTO desks VALUES(?,?,?,?)", (key, *data[1:]))
            db.commit()
            db.close()

    def restore(self):
        recover_pilot(self.before, self.after, self.out, self.tenant,
                      self.receipt(self.first), self.receipt(self.last))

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

    def add_paid_history(self):
        for path, key in [(self.before, self.project), (self.after, self.tenant + ":" + self.project)]:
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
                        sent=100, result="file", receipt=cost["receipt"], evidence=cost, actual=10)
            db.execute("INSERT INTO desk_paid VALUES(?,?,?,'海河',?,NULL,?)",
                       ("job", key, json.dumps(task), cost["receipt"], b"image"))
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

    def test_stale_destination_sidecar_keeps_recovery_closed(self):
        sidecar = Path(str(self.out) + "-wal")
        sidecar.write_bytes(b"retained")
        with self.assertRaises(FileExistsError):
            self.restore()
        self.assertFalse(self.out.exists())
        self.assertEqual(sidecar.read_bytes(), b"retained")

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


if __name__ == "__main__":
    unittest.main()
