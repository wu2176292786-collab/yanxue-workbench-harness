"""Single offline A5 renderer. Only this Unix socket is shared with the backend.

No arbitrary file names, command arguments, destinations or credentials on the
wire. All intermediate files are private to one request in the worker tmpfs.
"""
import os
from pathlib import Path
import re
import socket
import socketserver
import stat
import struct
import sys
from tempfile import TemporaryDirectory
from threading import Lock

sys.path.insert(0, '/app/layout')
from render import render, Reject

SOCKET = Path('/run/student-a5/renderer.sock')
MAGIC = b'A5R1'
LOCK = Lock()
MIB = 1024 * 1024


def take(stream, length, limit):
    if not 0 < length <= limit:
        raise ValueError()
    data = stream.read(length)
    if len(data) != length:
        raise ValueError()
    return data


def block(stream, limit):
    n, = struct.unpack('!I', take(stream, 4, 4))
    return take(stream, n, limit)


class Handler(socketserver.StreamRequestHandler):
    timeout = 12

    def handle(self):
        try:
            if take(self.rfile, 4, 4) != MAGIC:
                return
            command = take(self.rfile, 1, 1)
            if command == b'P':
                self.wfile.write(MAGIC + b'P')
                return
            if command not in (b'0', b'1'):
                return
            if not LOCK.acquire(blocking=False):
                self.wfile.write(MAGIC + b'B')
                return
            try:
                self.run_job(command == b'1')
            finally:
                LOCK.release()
        except (OSError, ValueError, Reject) as exc:
            # Never return a path, draft, provider value or process traceback.
            try:
                self.wfile.write(MAGIC + (b'L' if isinstance(exc, Reject) else b'E'))
            except OSError:
                pass

    def run_job(self, proof):
        with TemporaryDirectory(prefix='student-', dir='/tmp') as tmp:
            folder = Path(tmp)
            src, assets, out = folder / 'draft.json', folder / 'assets', folder / 'out'
            src.write_bytes(block(self.rfile, 512 * 1024))
            assets.mkdir(mode=0o700)
            count = take(self.rfile, 1, 1)[0]
            if count > 6:
                raise ValueError()
            for _ in range(count):
                key = block(self.rfile, 64).decode('ascii')
                if not re.fullmatch(r'[-_A-Za-z0-9]{1,64}', key):
                    raise ValueError()
                with (assets / (key + '.png')).open('xb') as f:
                    f.write(block(self.rfile, 8 * MIB))
            if self.rfile.read(1):
                raise ValueError()
            render(src, out, assets, proof)
            files = [out / 'manifest.json', out / 'handbook.pdf', out / 'handbook.docx']
            sizes = [p.stat().st_size for p in files]
            if not all(0 < n <= cap for n, cap in zip(sizes, (65536, 32*MIB, 56*MIB))):
                raise ValueError()
            self.wfile.write(MAGIC + b'R' + struct.pack('!III', *sizes))
            for path in files:
                with path.open('rb') as f:
                    while chunk := f.read(256 * 1024):
                        self.wfile.write(chunk)


class Worker(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def handle_error(self, request, address):
        print('student-a5: failed to produce output', file=sys.stderr, flush=True)


def offline():
    # Linux may enumerate unconfigured tunnel interfaces even with Docker
    # --network none. IFF_UP is flag bit zero; ignore non-device pseudo-files.
    net = Path('/sys/class/net')
    if not (net / 'lo').is_dir():
        return False
    for item in net.iterdir():
        if item.is_dir() and item.name != 'lo':
            if int((item / 'flags').read_text().strip(), 0) & 1:
                return False
    for row in Path('/proc/net/route').read_text().splitlines()[1:]:
        if row.strip() and row.split()[0] != 'lo':
            return False
    routes6 = Path('/proc/net/ipv6_route')
    if routes6.exists():
        for row in routes6.read_text().splitlines():
            if row.strip() and row.split()[-1] != 'lo':
                return False
    return True


def main():
    os.umask(0o077)
    folder = SOCKET.parent.lstat()
    if (os.geteuid() != 65532 or not stat.S_ISDIR(folder.st_mode)
            or folder.st_uid != os.geteuid() or folder.st_gid != os.getegid()
            or folder.st_mode & 0o027 or not offline()):
        raise RuntimeError('A5 requires a private run directory and network isolation')
    if SOCKET.is_socket() and not SOCKET.is_symlink() and SOCKET.stat().st_uid == os.geteuid():
        # Only reclaim a dead predecessor, never disconnect an active worker.
        with socket.socket(socket.AF_UNIX) as probe:
            try:
                probe.connect(str(SOCKET))
            except ConnectionRefusedError:
                SOCKET.unlink()
            else:
                raise RuntimeError('student-a5 worker already listening')
    with Worker(str(SOCKET), Handler) as server:
        SOCKET.chmod(0o660)
        server.serve_forever()


if __name__ == '__main__':
    main()
