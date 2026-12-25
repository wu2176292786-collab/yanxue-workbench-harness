"""Run as root on the Docker host. Only aggregate diagnostics leave the host."""

import argparse
import collections
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager

import jwt


def docker(*argv):
    return subprocess.check_output(
        ["docker", *argv], text=True, timeout=45, stderr=subprocess.DEVNULL
    ).strip()


def one(service):
    ids = docker(
        "ps",
        "-q",
        "--filter",
        "label=com.docker.compose.project=yx-cloud",
        "--filter",
        "label=com.docker.compose.service=" + service,
    ).split()
    if len(ids) != 1:
        raise ValueError("ambiguous service")
    return json.loads(docker("inspect", ids[0]))[0]


def environ(c):
    return dict(item.split("=", 1) for item in c["Config"]["Env"])


def signed_owner(path, env):
    # A stopped instance can have an expired receipt. Never use it for authentication.
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NOATIME
    try:
        with open_dir(path, flags) as root, open_dir("tenant", flags, root) as tenant:
            fd = os.open("token", flags | os.O_NONBLOCK, dir_fd=tenant)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as fh:
        info = os.fstat(fd)
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_mode & 0o077
            or info.st_size > 8192
        ):
            raise ValueError("unexpected token file")
        claims = jwt.decode(
            fh.read().strip(),
            env["YX_TENANT_TOKEN_SECRET"],
            algorithms=["HS256"],
            audience=env["YX_TENANT_TOKEN_AUDIENCE"],
            issuer=env["YX_TENANT_TOKEN_ISSUER"],
            options={
                "verify_exp": False,
                "require": ["exp", "iat", "nbf", "sub", "inst"],
            },
        )
    if type(claims["exp"]) is not int or claims["exp"] <= claims["iat"]:
        raise ValueError("invalid receipt lifetime")
    return claims["sub"], claims["inst"], claims["exp"] <= time.time()


@contextmanager
def open_dir(path, flags, base=None):
    fd = os.open(path, flags | os.O_DIRECTORY, dir_fd=base)
    try:
        yield fd
    finally:
        os.close(fd)


def inventory():
    spawner = one("spawner")
    env = environ(spawner)
    database = one("spawner-pg")
    backend = environ(one("study-backend"))
    if not env.get("YX_TENANT_TOKEN_SECRET") or env[
        "YX_TENANT_TOKEN_SECRET"
    ] != backend.get("TENANT_TOKEN_SECRET"):
        raise ValueError("different signer")
    query = """BEGIN READ ONLY;
      SELECT json_build_array(i.status,i.id,i.user_id,i.tenant_id,i.volume_name,i.container_id,
                  u.tenant_id=i.tenant_id,u.status,i.last_active_at IS NOT NULL)
      FROM instances i LEFT JOIN users u ON u.id=i.user_id WHERE i.volume_name IS NOT NULL OR i.status<>'destroyed';
      COMMIT;"""
    rows = [
        json.loads(row)
        for row in docker(
            "exec",
            database["Id"],
            "psql",
            "-XqAt",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "yx",
            "-d",
            "yx_spawner",
            "-c",
            query,
        ).splitlines()
    ]
    names = [
        n
        for n in docker("volume", "ls", "-q").splitlines()
        if n.startswith(("yx-tenant-", "yx-prewarm-")) and n.endswith("-data")
    ]
    if not names:
        raise ValueError("empty host")
    vols = {v["Name"]: v for v in json.loads(docker("volume", "inspect", *names))}
    mounts = collections.defaultdict(list)
    ids = docker("ps", "-aq").split()
    # Avoid loading other applications' container environments.
    template = (
        "{{json .Id}} {{json .State.Running}} {{json .Config.Labels}} {{json .Mounts}}"
    )
    for record in docker("inspect", "--format", template, *ids).splitlines():
        cid, running, details = record.split(" ", 2)
        labels, end = json.JSONDecoder().raw_decode(details)
        c = {
            "Id": json.loads(cid),
            "State": {"Running": json.loads(running)},
            "Config": {"Labels": labels},
            "Mounts": json.loads(details[end:]),
        }
        for m in c["Mounts"]:
            if m.get("Name") in vols:
                if m["Type"] != "volume" or not m["RW"] or len(c["Mounts"]) != 1:
                    raise ValueError("unexpected mount")
                mounts[m["Name"]].append(
                    (
                        c["Id"],
                        m["Destination"],
                        c["Config"]["Labels"] or {},
                        c["State"]["Running"],
                    )
                )
    return env, rows, vols, mounts


def classify(env, rows, vols, mounts):
    result = {}
    stats = collections.Counter()
    live = [r for r in rows if r[0] != "destroyed"]
    stats["missing"] = sum(r[4] not in vols for r in live)
    for name, v in vols.items():
        current = [r for r in live if r[4] == name]
        historic = [r for r in rows if r[0] == "destroyed" and r[4] == name]
        stats["volumes"] += 1
        owner = (v.get("Labels") or {}).get("yx.spawner.owner")
        if not owner:
            stats["legacy"] += 1
        if (
            (owner and owner != (env.get("YX_INSTANCE_OWNER") or "yx-cloud"))
            or v["Driver"] != "local"
            or v.get("Options")
        ):
            result[name] = "foreign"
            continue
        path = v["Mountpoint"]
        if (
            path != "/var/lib/docker/volumes/" + name + "/_data"
            or os.path.realpath(path) != path
            or not os.path.isdir(path)
        ):
            result[name] = "invalid_path"
            continue
        try:
            proof = signed_owner(v["Mountpoint"], env)
        except (jwt.InvalidTokenError, ValueError, OSError):
            result[name] = "invalid_receipt"
            continue
        if not current:
            stats["retired_db_match"] += bool(historic)
            stats["retired_mounted"] += bool(mounts[name])
            stats["retired_signed"] += bool(proof)
            stats["retired_instance_match"] += bool(
                proof and any(r[1] == proof[1] for r in historic)
            )
            result[name] = (
                "quarantine"
                if len(historic) == 1
                and not mounts[name]
                and not proof
                and not historic[0][2]
                and not historic[0][3]
                and not historic[0][8]
                and name == f"yx-prewarm-{historic[0][1]}-data"
                else "unresolved"
            )
            continue
        if len(current) != 1:
            result[name] = "ambiguous"
            continue
        status, inst, user, tenant, _, cid, matched, account, _ = current[0]
        warm = name == f"yx-prewarm-{inst}-data"
        pool = status == "prewarmed" and not user and not tenant and warm
        if status not in ("stopped", "ready", "prewarmed") or (
            status == "prewarmed" and not pool
        ):
            result[name] = "transitional"
            continue
        if not re.fullmatch(r"inst_[0-9a-f]{16}", inst) or not (
            pool
            or (
                matched
                and (account == "active" or (account == "disabled" and status == "stopped"))
                and user
                and tenant
                and (warm or name == f"yx-tenant-{tenant}-data")
            )
        ):
            result[name] = "binding_conflict"
            continue
        if pool and proof or not pool and (not proof or proof[:2] != (tenant, inst)):
            result[name] = "receipt_mismatch" if proof else "no_receipt"
            continue
        if proof:
            if status == "ready" and proof[2]:
                result[name] = "expired_live"
                continue
            stats["expired_historical"] += proof[2]
            stats["disabled"] += account == "disabled"
        if mounts[name]:
            if len(mounts[name]) != 1:
                result[name] = "duplicate_mount"
                continue
            actual, dest, labels, running = mounts[name][0]
            if (
                cid != actual
                or dest != "/data"
                or labels.get("yx.instance-id") != inst
                or labels.get("yx.spawner.owner", "yx-cloud")
                != (env.get("YX_INSTANCE_OWNER") or "yx-cloud")
                or (pool and labels.get("yx.prewarm") != "true")
                or (labels.get("yx.prewarm") == "true" and "yx.tenant-id" in labels)
                or labels.get("yx.spawner.managed") != "true"
                or (
                    labels.get("yx.prewarm") == "true"
                    and (
                        not warm or labels.get("yx.adopted-tenant-id", tenant) != tenant
                    )
                )
                or (
                    labels.get("yx.prewarm") != "true"
                    and labels.get("yx.tenant-id") != tenant
                )
                or running != (status in ("prewarmed", "ready"))
            ):
                result[name] = "mount_conflict"
                continue
        elif status != "stopped":
            result[name] = "missing_mount"
            continue
        result[name] = "pool" if pool else ("adopted" if warm else "tenant")
    return result, stats


def volume_grants(state, result):
    """Only call after classify. This object is private, never log it."""
    env, rows, volumes, mounts = state
    if not volumes or set(result) != set(volumes) or set(result.values()) - {
        "tenant", "adopted", "pool", "quarantine"
    }:
        raise ValueError("unresolved inventory")
    live = [r for r in rows if r[0] != "destroyed"]
    if {r[4] for r in live} != {n for n in result if result[n] != "quarantine"}:
        raise ValueError("missing volume")
    for index in (1, 2, 3, 4, 5):
        values = [r[index] for r in live if r[index]]
        if len(values) != len(set(values)):
            raise ValueError("ambiguous binding")
    default = docker("image", "inspect", env["YX_INSTANCE_IMAGE"], "--format", "{{.Id}}")
    pin = env.get("YX_INSTANCE_CANARY_IMAGE_ID")
    pilot = env.get("YX_DESK_PILOT_INSTANCE")
    user = env.get("YX_INSTANCE_CANARY_USER_ID")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", default):
        raise ValueError("invalid default image")
    if any((pin, pilot, user, env.get("YX_DESK_PILOT_TENANT"), env.get("YX_STUDENT_A5_PILOT_USER_ID"))):
        if (not re.fullmatch(r"sha256:[0-9a-f]{64}", pin or "") or not user or not pilot
                or user != env.get("YX_STUDENT_A5_PILOT_USER_ID")
                or not any(r[1] == pilot and r[2] == user and r[3] == env.get("YX_DESK_PILOT_TENANT")
                           and r[6] and r[3] for r in live)):
            raise ValueError("unverified pilot image binding")
    entries = []
    for name in sorted(volumes):
        retired = result[name] == "quarantine"
        row, = (r for r in rows if r[4] == name and (r[0] == "destroyed") == retired)
        vol = volumes[name]
        labels = vol.get("Labels") or {}
        if labels not in ({}, {"yx.spawner.managed": "true"}):
            raise ValueError("unexpected historical labels")
        entries.append({
            "volume": name, "created": vol["CreatedAt"], "instance": row[1],
            "image": pin if row[1] == pilot else default,
            "tenant": row[3], "original": row[5] if mounts[name] else None,
            "mode": "use" if row[7] == "active" and result[name] in ("tenant", "adopted") else "hold",
        })
    return {"owner": env.get("YX_INSTANCE_OWNER") or "yx-cloud", "volumes": entries}


def run(*command):
    return subprocess.check_output(command, stderr=subprocess.DEVNULL, timeout=120)


@contextmanager
def mountpoint():
    # Never recurse into a mount after a failed unmount.
    root = tempfile.mkdtemp(dir="/run", prefix="exp11-")
    try:
        yield root
    finally:
        os.rmdir(root)


def verify_grants(state, result):
    """Replay only a minimal snapshot. Never forward a Docker socket, env or receipt."""
    _, rows, volumes, mounts = state
    manifest = volume_grants(state, result)
    proxy = environ(one("docker-api-proxy"))
    if manifest["owner"] != proxy["YX_PROXY_OWNER"] or manifest["owner"] == proxy["YX_PROXY_LEGACY_OWNER"]:
        raise ValueError("unexpected owner")
    images = proxy["YX_PROXY_ALLOWED_IMAGES"]
    network = proxy["YX_PROXY_TENANT_NETWORK"]
    containers, report = [], []
    for i, entry in enumerate(manifest["volumes"], start=1):
        name = entry["volume"]
        row, = (r for r in rows if r[1] == entry["instance"])
        if entry["original"]:
            c, = json.loads(docker("inspect", entry["original"]))
            host = c["HostConfig"]
            if (c["Image"] != entry["image"] or c["Image"] not in images.split() or host["NetworkMode"] != network or
                    host["Runtime"] != "runsc" or not host["ReadonlyRootfs"] or host["Privileged"] or
                    host["CapDrop"] != ["ALL"] or not any(
                        s.startswith("seccomp=") and s != "seccomp=unconfined"
                        for s in host["SecurityOpt"]
                    )):
                raise ValueError("unexpected live configuration")
            containers.append({
                **{k: c[k] for k in ("Id", "Name", "Mounts", "Image")},
                "Config": {"Labels": c["Config"]["Labels"]},
            })
        proof = signed_owner(volumes[name]["Mountpoint"], state[0])
        report.append({
            "index": i, "role": result[name], "account": row[7], "status": row[0],
            "mounts": len(mounts[name]), "mode": entry["mode"],
            "receipt": "none" if not proof else "expired" if proof[2] else "valid",
        })
    payload = dict(manifest=manifest, images=images, network=network,
                   containers=containers, volumes=volumes)
    with mountpoint() as root:
        subprocess.run(
            ["node", str(Path(__file__).with_name("exp12-verify-grants.mjs")), root],
            input=json.dumps(payload).encode(), timeout=60, check=True,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    return report


def rehearse(state, result, verify=False):
    # Only run inside a new private mount namespace. No bind is ever writable by rsync.
    if os.readlink("/proc/self/ns/mnt") == os.readlink(
        "/proc/1/ns/mnt"
    ) or not os.path.ismount("/run"):
        raise RuntimeError("requires a private mount namespace")
    for path in ("/", "/run"):
        if (
            run("findmnt", "-n", "-o", "PROPAGATION", "--target", path).strip()
            != b"private"
        ):
            raise RuntimeError("mounts can propagate")
    env, rows, volumes, mounts = state
    report = verify_grants(state, result) if verify else []
    totals = collections.Counter()
    flags = ["rsync", "-aHAXSx", "--numeric-ids", "--no-devices", "--no-specials"]
    for name, role in result.items():
        if role not in ("tenant", "adopted") or (mounts[name] and not verify):
            continue
        rows_for_name = [r for r in rows if r[4] == name and r[0] != "destroyed"]
        if len(rows_for_name) != 1 or rows_for_name[0][0] not in ("ready", "stopped"):
            continue
        vol = volumes[name]
        source = vol["Mountpoint"]
        if (
            source != "/var/lib/docker/volumes/" + name + "/_data"
            or os.path.realpath(source) != source
        ):
            raise ValueError("untrusted path")
        with mountpoint() as root:
            run(
                "mount",
                "-t",
                "tmpfs",
                "-o",
                "size=1536M,mode=0700,nosuid,nodev,noexec",
                "tmpfs",
                root,
            )
            try:
                snapshot, stage, back = [
                    root + "/" + d for d in ["snapshot", "stage", "back"]
                ]
                os.mkdir(snapshot)
                run("mount", "--bind", source, snapshot)
                try:
                    run(
                        "mount",
                        "-o",
                        "remount,bind,ro,nodev,nosuid,noexec,noatime",
                        snapshot,
                    )
                    if not os.statvfs(snapshot).f_flag & os.ST_RDONLY:
                        raise ValueError("writable source")
                    if run(
                        "find",
                        snapshot,
                        "-xdev",
                        "!",
                        "-type",
                        "f",
                        "!",
                        "-type",
                        "d",
                        "!",
                        "-type",
                        "l",
                        "-print",
                        "-quit",
                    ):
                        raise ValueError("special file on source")
                    for a, b in [(snapshot, stage), (stage, back)]:
                        run(*flags, a + "/", b + "/")
                        # --dry-run reports excess files too. No production path is a destination.
                        if run(
                            *flags,
                            "--dry-run",
                            "--delete",
                            "--checksum",
                            "--itemize-changes",
                            snapshot + "/",
                            b + "/",
                        ):
                            raise RuntimeError("copy mismatch")
                    if signed_owner(back, env)[:2] != signed_owner(snapshot, env)[:2]:
                        raise ValueError("receipt changed")
                    totals["online" if mounts[name] else role] += 1
                finally:
                    run("umount", snapshot)
            finally:
                run("umount", root)
    fresh = inventory()
    fresh_result, stats = classify(*fresh)
    if (
        not totals
        or fresh_result != result
        or stats["missing"]
        or sorted(rows) != sorted(fresh[1])
        or (verify and volume_grants(state, result) != volume_grants(fresh, fresh_result))
    ):
        raise RuntimeError("inventory changed, recheck before proceeding")
    excluded = len(result) - sum(totals.values())
    online = totals.pop("online", 0)
    return {"offline_verified": totals, "online_read_only": online, "excluded": excluded,
            "grants_replayed_and_revoked": report}


def main():
    parser = argparse.ArgumentParser(
        description="Attribution and offline verification only. Never authorizes cutover."
    )
    parser.add_argument("--rehearse", action="store_true")
    parser.add_argument("--verify-grants", action="store_true",
                        help="Private replay and online readback in the rehearsal namespace")
    args = parser.parse_args()
    if args.verify_grants and not args.rehearse:
        parser.error("--verify-grants needs --rehearse")
    state = inventory()
    result, stats = classify(*state)
    blocked = stats["missing"] or set(result.values()) - {
        "tenant",
        "adopted",
        "pool",
        "quarantine",
    }
    if args.rehearse and not blocked:
        print(json.dumps(rehearse(state, result, args.verify_grants), sort_keys=True), flush=True)
    print(
        json.dumps(
            {
                "scope": "attribution-only",
                "stats": stats,
                "classification": collections.Counter(result.values()),
            },
            sort_keys=True,
        )
    )
    return int(bool(blocked))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001 - never print paths or credentials from the exception
        frame = error.__traceback__
        while frame.tb_next and frame.tb_next.tb_frame.f_code.co_filename == __file__:
            frame = frame.tb_next
        sys.exit(f"incomplete host audit: {type(error).__name__} at line {frame.tb_lineno}")
