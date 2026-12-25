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
