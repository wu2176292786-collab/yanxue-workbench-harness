"""Standalone worker. Only a private local SQLite volume is shared with the API."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
TTL = 24*60*60*1000
# 条幅类大幅面（800×70cm=49MP 输出）在限核容器里合法需要 20 分钟以上——
# 超时是僵尸任务守卫，不是尺寸门；尺寸约束由渲染器自身的 16×/128MiB 上限承担。
TIMEOUT_S = int(os.environ.get('YX_PRESS_TIMEOUT_S') or 2400)
stop = False
dual_ready = False


def now():
    return int(time.time()*1000)


def shutdown(*_):
    global stop
    stop = True


def connect(folder):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(folder/'press.db', timeout=5, isolation_level=None)
    db.executescript((HERE/'schema.sql').read_text())
    return db


def beat(db):
    stamp = now()
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT OR REPLACE INTO worker VALUES(1,?)", (stamp,))
        db.execute("INSERT OR REPLACE INTO desk_worker VALUES(1,?)", (stamp,))
        if dual_ready:
            db.execute("INSERT OR REPLACE INTO dual_worker VALUES(1,?)", (stamp,))
        else:
            db.execute("DELETE FROM dual_worker")


def cleanup(db, folder):
    t = now()
    # No redelivery after a crash. A new request requires another explicit click.
    db.execute("""UPDATE jobs SET state='failed',error='处理进程中断，请重新提交',updated=?,
               source=NULL,outlines=NULL WHERE state='running' AND updated<?""", (t, t-120000))
    for (jid,) in db.execute("""SELECT id FROM jobs WHERE state!='running' AND
                       (updated<? OR state IN ('failed','cancelled'))""", (t-TTL,)).fetchall():
        if re.fullmatch(r'[0-9a-f-]{36}', jid):
            shutil.rmtree(folder/jid, ignore_errors=True)
    db.execute("DELETE FROM jobs WHERE updated<? AND state!='running'", (t-TTL,))


def process(db, folder):
    job = db.execute("""UPDATE jobs SET state='running',updated=?,progress=2
                     WHERE id=(SELECT id FROM jobs WHERE state='queued' ORDER BY created,rowid LIMIT 1)
                     AND NOT EXISTS(SELECT 1 FROM jobs WHERE state='running') RETURNING id,spec""", (now(),)).fetchone()
    if not job:
        return False
    jid = job[0]
    assert re.fullmatch(r'[0-9a-f-]{36}', jid)
    work = folder/jid
    start = time.monotonic()
    error, result, child = '印刷文件处理失败，请检查底图和服务环境', None, None
    try:
        work.mkdir(mode=0o700)
        dual = dual_ready and json.loads(job[1]).get('engine') == 'dual-v1'
        child = subprocess.Popen([sys.executable, '-P', str(HERE/'render.py'), str(folder), jid],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                                 env={'PATH': os.environ['PATH'], 'YX_PRESS_DUAL': 'on' if dual else 'off', 'OPENBLAS_NUM_THREADS': '1',
                                      'YX_NCNN_THREADS': os.environ.get('YX_NCNN_THREADS', '2'),
                                      'OMP_NUM_THREADS': '1', 'PYTHONDONTWRITEBYTECODE': '1'})
        while True:
            try:
                out, _ = child.communicate(timeout=1)
            except subprocess.TimeoutExpired:
                beat(db)
                if stop or not db.execute("UPDATE jobs SET updated=? WHERE id=? AND state='running'", (now(), jid)).rowcount:
                    error = '任务已停止或服务重启，请重新提交'
                    break
                if time.monotonic()-start > TIMEOUT_S:
                    error = '处理超时，请缩小成品尺寸'
                    break
                continue
            if child.returncode == 0:
                result = json.dumps(json.loads(out))
            elif child.returncode == 42:
                error = out.strip()[:140]
            elif child.returncode == 24:
                error = '裁切区域太窄，请换用接近成品比例的底图'
            break
    except (OSError, ValueError):
        pass
    finally:
        if child and child.poll() is None:
            child.kill()
            child.wait()
        if result:
            saved = db.execute("""UPDATE jobs SET state='ready',progress=100,result=?,source=NULL,updated=?
                                  WHERE id=? AND state='running'""", (result, now(), jid)).rowcount
        else:
            saved = 0
            db.execute("""UPDATE jobs SET state='failed',error=?,source=NULL,outlines=NULL,updated=?
                         WHERE id=? AND state='running'""", (error, now(), jid))
        if not saved:
            shutil.rmtree(work, ignore_errors=True)
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true')
    parser.add_argument('--health', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    folder = Path(os.environ['YX_PRESS_DIR']).resolve()
    db = connect(folder)
    if args.health:
        sys.exit(0 if db.execute("SELECT 1 FROM worker WHERE heartbeat>?", (now()-15000,)).fetchone() else 1)
    # Fail startup rather than claiming jobs with missing runtime dependencies.
    from render import load_net
    load_net()
    global dual_ready
    if os.environ.get('YX_PRESS_DUAL') == 'on':
        try:
            from dual import verify_models, net
            verify_models()
            for name in ('digital-art-4x', 'upscayl-lite-4x'):
                net(name)
            dual_ready = True
        except Exception as exc:
            print('双阶段模型不可用，继续标准制版', exc, file=sys.stderr)
    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    last = 0
    while not stop:
        beat(db)
        if now()-last > 30000:
            cleanup(db, folder)
            last = now()
        ran = process(db, folder)
        if args.once:
            break
        if not ran:
            time.sleep(1)
    db.close()


if __name__ == '__main__':
    main()
