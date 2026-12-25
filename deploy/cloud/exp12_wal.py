"""Offline T04 snapshot gate for PostgreSQL 17, 8 KiB pages, 16 MiB segments.

Pin primary identity, timeline, layout and catalog relations before capture.
Never log decoder output. Keep locks, activity, dump and file checks in force
on both the empty and nonempty paths.
"""
from collections import Counter
import re


_LSN = r"[0-9A-F]{1,8}/[0-9A-F]{1,8}"
_RECORD = re.compile(
    rf"rmgr: (\w+) +len \(rec/tot\): +\d+/ *(\d+), tx: +0, "
    rf"lsn: ({_LSN}), prev ({_LSN}), desc: (\w+)(?: (.*))?"
)
_BACKGROUND = {("XLOG", "CHECKPOINT_REDO"), ("XLOG", "CHECKPOINT_ONLINE"),
               ("Standby", "RUNNING_XACTS")}
_PAGE = 8192
_SEGMENT = 16 * 1024 * 1024


def _position(lsn):
    if not re.fullmatch(_LSN, lsn):
        raise ValueError("invalid WAL position")
    high, low = lsn.split("/")
    return (int(high, 16) << 32) + int(low, 16)


def _skip_header(pos):
    if pos % _PAGE:
        return pos
    return pos + (24 if pos % _SEGMENT else 40)


def _end(pos, size):
    # Total record length excludes continuation page headers and MAXALIGN.
    if not 24 <= size <= 1024 * 1024:
        raise ValueError("unexpected WAL record size")
    while size:
        pos = _skip_header(pos)
        used = min(size, _PAGE - pos % _PAGE)
        pos += used
        size -= used
    return (pos + 7) & ~7


def _bounds(start, end, flushed):
    cursor, stop = _position(start), _position(end)
    if not cursor or cursor % 8 or stop % 8 or stop < cursor or _position(flushed) < stop:
        raise ValueError("invalid or unflushed WAL interval")
    return cursor, stop


def verify_capture(start, end, flushed, *, relations, decode):
    """decode(start, end) runs unfiltered pg_waldump and returns a text CompletedProcess."""
    first, stop = _bounds(start, end, flushed)
    records = ""
    if first < stop:
        result = decode(start, end)
        if result.returncode != 0 or not isinstance(result.stdout, str):
            raise ValueError("WAL decoder failed")
        records = result.stdout
    return verify_window(start, end, flushed, records, relations=relations)


def verify_window(start, end, flushed, records, *, relations):
    """Check already decoded records, using empty text for equal positions."""
    cursor, stop = _bounds(start, end, flushed)
    counts = Counter()
    previous = None
    for line in records.splitlines():
        match = _RECORD.fullmatch(line)
        if not match:
            raise ValueError("transaction or unrecognized WAL record")
        manager, size, here, prev, kind, detail = match.groups()
        pos = _position(here)
        if pos != _skip_header(cursor) or _position(prev) >= pos or (
                previous is not None and _position(prev) != previous):
            raise ValueError("discontinuous WAL")
        if (manager, kind) == ("Heap2", "PRUNE_ON_ACCESS"):
            # A read can prune dead tuples. Never allow a generic Heap2 record.
            ref = re.search(r"blkref #0: rel (\d+/\d+/\d+) blk \d+", detail or "")
            if not ref or detail.count("blkref") != 1 or ref[1] not in relations:
                raise ValueError("unverified pruning relation")
        elif (manager, kind) not in _BACKGROUND or not detail or "blkref" in detail:
            raise ValueError("unexpected WAL activity")
        previous, cursor = pos, _end(pos, int(size))
        counts[manager + "/" + kind] += 1
    # At a page boundary the insert pointer can already skip the next header.
    # Require an actual final record and full flush through the sampled END.
    if cursor != stop and (previous is None or cursor % _PAGE or stop != _skip_header(cursor)):
        raise ValueError("incomplete WAL coverage")
    return dict(counts)
