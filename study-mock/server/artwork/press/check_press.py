"""Offline regression for the isolated spool, vector boundaries and overlapping tiles."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import patch
import dual, worker
from uuid import uuid4

from render import Rejected, cv, np, vectors, raster, enhance4, load_net
from worker import cleanup, connect, now, process, TTL


class CheckPress(TestCase):
    def test_dual_heartbeat_and_fallback(self):
        with TemporaryDirectory() as tmp:
            db = connect(Path(tmp))
            with patch.object(worker, 'dual_ready', True):
                worker.beat(db)
                self.assertEqual(db.execute('SELECT COUNT(*) FROM worker JOIN dual_worker USING(id,heartbeat)').fetchone()[0], 1)
            with patch.object(worker, 'dual_ready', False):
                worker.beat(db)
                self.assertIsNone(db.execute('SELECT * FROM dual_worker').fetchone())
                self.assertIsNotNone(db.execute('SELECT * FROM worker').fetchone())
            db.close()

    def test_reject_bad_dual_orders_before_loading_weights(self):
        spec = dict(mmW=12000, mmH=1000, width=35451, height=2971, dpi=75, bleed=3, dualTop=276, compensate=True)
        src = np.zeros((724, 2172, 3), np.uint8)
        for change in [dict(dualTop=-1), dict(dualTop=544), dict(bleed=5), dict(dpi=150),
                       dict(width=35452), dict(compensate=False)]:
            with self.subTest(change=change), self.assertRaises(Rejected):
                dual.raster(src, {**spec, **change}, None, lambda _: None, Rejected)

    def test_vector_safety(self):
        spec = dict(trimW=100, trimH=100, lines=1, scrims=0)
        self.assertEqual(len(vectors('<svg><path d="M 10 10 L 50 20 L 60 60 Z"/></svg>', spec)), 1)
        for body in ['<path d="M 0 0 L 40 20 L 60 60 Z"/>', '<text>missing</text>', '',
                     '<path stroke="#ffffff" stroke-width="5" d="M 2 2 L 60 50 Z"/>']:
            with self.assertRaises(Rejected):
                vectors('<svg>'+body+'</svg>', spec)

    def test_actual_halo(self):
        # Both axes cross a 4x tile boundary; odd dimensions exercise partial tiles.
        src = np.random.default_rng(42).integers(0, 256, (391, 417, 3), dtype=np.uint8)
        encoded = cv.imencode('.png', src)[1].tobytes()
        tile, scale, _ = raster(encoded, 417*4, 391*4, lambda _: None)
        net = load_net()
        full = enhance4(src, net)
        diff = cv.absdiff(full, tile)
        self.assertEqual(scale, 4)
        self.assertLessEqual(int(diff.max()), 3)
        self.assertLess(float(diff.mean()), .02)
        with self.assertRaises(Rejected):
            raster(encoded, 417*17, 391*17, lambda _: None)

    def test_restart_expiry_and_no_automatic_retry(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = connect(root)
            def insert(state, age):
                jid = str(uuid4())
                db.execute("""INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                           (jid, 'a', 'p', 'r', 'key', 'hash', now()-age, state, now()-age,
                            0, None, '{}', b'bytes', '<svg/>', None))
                (root/jid).mkdir()
                (root/jid/'proof.pdf').touch()
                return jid
            crashed = insert('running', 125000)
            active = insert('running', 1000)
            expired = insert('ready', TTL+1)
            fresh = insert('ready', 100)
            queued = insert('queued', 200)
            db.close()
            db = connect(root)
            cleanup(db, root)
            self.assertFalse(process(db, root))
            self.assertEqual(db.execute('SELECT state,source,outlines FROM jobs WHERE id=?', (crashed,)).fetchone(),
                             ('failed', None, None))
            self.assertFalse((root/crashed).exists())
            self.assertFalse((root/expired).exists())
            self.assertTrue((root/fresh).exists())
            for jid, state in [(active, 'running'), (queued, 'queued')]:
                self.assertEqual(db.execute('SELECT state FROM jobs WHERE id=?', (jid,)).fetchone()[0], state)
            db.close()


if __name__ == '__main__':
    main()
