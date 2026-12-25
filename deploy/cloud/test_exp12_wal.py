import unittest

from exp12_wal import verify_window


CHECKPOINT = """rmgr: XLOG        len (rec/tot):     30/    30, tx:          0, lsn: 0/015784A0, prev 0/01578108, desc: CHECKPOINT_REDO wal_level replica
rmgr: Standby     len (rec/tot):     50/    50, tx:          0, lsn: 0/015784C0, prev 0/015784A0, desc: RUNNING_XACTS nextXid 740 latestCompletedXid 739 oldestRunningXid 740
rmgr: XLOG        len (rec/tot):    114/   114, tx:          0, lsn: 0/015784F8, prev 0/015784C0, desc: CHECKPOINT_ONLINE redo 0/15784A0; tli 1"""
PRUNE = ("rmgr: Heap2       len (rec/tot):     52/    52, tx:          0, lsn: 0/01670078, "
         "prev 0/01670050, desc: PRUNE_ON_ACCESS , isCatalogRel: F, blkref #0: rel 1663/5/1255 blk 17")


def check(text, start="0/15784A0", end="0/1578570", flushed="0/2000000"):
    return verify_window(start, end, flushed, text, relations={"1663/5/1255"})


class SnapshotWalTest(unittest.TestCase):
    def test_checkpoint(self):
        self.assertEqual(check(CHECKPOINT), {"XLOG/CHECKPOINT_REDO": 1,
                                             "Standby/RUNNING_XACTS": 1,
                                             "XLOG/CHECKPOINT_ONLINE": 1})

    def test_empty_interval_only(self):
        self.assertEqual(check("", end="0/15784A0"), {})
        for text in ("", "pg_waldump: error", CHECKPOINT + "\nunknown"):
            with self.assertRaises(ValueError):
                check(text)

    def test_missing_duplicate_and_disconnected_records(self):
        a, b, c = CHECKPOINT.splitlines()
        for rows in ([a, b], [a, c], [b, c], [a, a, b, c], [b, a, c],
                     [a, b, c.replace("prev 0/015784C0", "prev 0/015784A0")]):
            with self.assertRaises(ValueError):
                check("\n".join(rows))

    def test_unknown_and_transactional_records(self):
        for text in (CHECKPOINT.replace("CHECKPOINT_REDO", "SWITCH"),
                     CHECKPOINT.replace("Standby", "Heap").replace("RUNNING_XACTS", "HOT_UPDATE"),
                     CHECKPOINT.replace("RUNNING_XACTS", "LOCK"),
                     CHECKPOINT.replace("tx:          0", "tx:        740")):
            with self.assertRaises(ValueError):
                check(text)

    def test_pruning_only_on_pinned_relations(self):
        def prune(text):
            return check(text, "0/1670078", "0/16700B0")
        self.assertEqual(prune(PRUNE), {"Heap2/PRUNE_ON_ACCESS": 1})
        for text in (PRUNE.replace("1255", "1256"), PRUNE.replace("1663/5", "1663/6"),
                     PRUNE.replace("PRUNE_ON_ACCESS", "MULTI_INSERT"),
                     PRUNE.split("blkref")[0], PRUNE + ", blkref #1: rel 1663/5/1 blk 2"):
            with self.assertRaises(ValueError):
                prune(text)

    def test_positions_and_flush(self):
        for kwargs in (dict(flushed="0/157856F"), dict(start="0/1578578"),
                       dict(start="0/15784A1"), dict(end="0/1578578"), dict(start="")):
            with self.assertRaises(ValueError):
                check(CHECKPOINT, **kwargs)

    def test_page_and_segment_headers(self):
        for start, first, end in (("0/2000", "0/2018", "0/2050"),
                                  ("0/1000000", "0/1000028", "0/1000060"),
                                  ("0/1FF0", "0/1FF0", "0/2040")):
            text = PRUNE.replace("0/01670078", first).replace("0/01670050", "0/1000")
            self.assertEqual(check(text, start, end), {"Heap2/PRUNE_ON_ACCESS": 1})


if __name__ == "__main__":
    unittest.main()
