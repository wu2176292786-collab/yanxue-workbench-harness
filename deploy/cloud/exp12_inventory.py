"""Read-only comparison source for the EXP-12 Compose preflight. Never authorizes rollout."""
import hashlib
import importlib.util
import json
import os
import sys
from pathlib import Path


def write_private(directory, reference, grants):
    directory.mkdir(mode=0o700)
    for name, data in (("grants", grants), ("reference", reference)):
        fd = os.open(directory / (name + ".json"), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o400)
        with os.fdopen(fd, "w") as out:
            json.dump(data, out, separators=(",", ":"))


def snapshot(s, b, grants, users, running, default, version):
    pilot = s["YX_DESK_PILOT_INSTANCE"]
    user = s["YX_INSTANCE_CANARY_USER_ID"]
    tenant = s["YX_DESK_PILOT_TENANT"]
    pin = s["YX_INSTANCE_CANARY_IMAGE_ID"]
    if (user != s["YX_STUDENT_A5_PILOT_USER_ID"] or user != users.get(pilot)
            or tenant != b["YX_DESK_PILOT_TENANT"] or pilot != b["YX_DESK_PILOT_INSTANCE"]
            or s["YX_DESK_PILOT_TOKEN"] == s["YX_PLATFORM_CONFIG_TOKEN"]):
        raise ValueError("pilot identity")
    assigned, = [g for g in grants["volumes"] if g["instance"] == pilot]
    if assigned["mode"] != "use" or assigned["tenant"] != tenant:
        raise ValueError("pilot grant")
    held = []
    for g in grants["volumes"]:
        if g["image"] != (pin if g is assigned else default):
            raise ValueError("image binding")
        if not g["original"]:
            continue
        if g["mode"] == "hold" and g["tenant"] is None:
            held.append(g["instance"])
            continue
        # An older ordinary workbench carries the shared credential. Never silently
        # rotate its catalog or rebuild a non-target account to make it compatible.
        if g is not assigned:
            raise ValueError("other live account")
        image, e = running[g["original"]]
        if (image != pin or e.get("YX_WEB_PROXY_TOKEN") != s["YX_PLATFORM_CONFIG_TOKEN"]
                or e.get("YX_PLATFORM_CONFIG_TOKEN") != s["YX_DESK_PILOT_TOKEN"]
                or e.get("YX_DESK_WORKER_TOKEN") != s.get("YX_DESK_WORKER_TOKEN")):
            raise ValueError("live pilot configuration")
    return dict(defaultImage=default, canaryImage=pin, pilotUser=user, pilotTenant=tenant,
                pilotInstance=pilot, pilotDigest=s["YX_DESK_PILOT_SHA256"],
                pilotVersion=version, heldPool=sorted(held), deskPaid=b.get("YX_DESK_PAID"))


def digest(data):
    return hashlib.sha256(json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def verify_packages(root, env, rows, pins):
    import io
    import re
    import tarfile

    def read(path):
        if path.resolve() != path or not path.is_file():
            raise ValueError("unsafe distribution path")
        return path.read_bytes()

    name = "dsh-study-material-design"
    replacements = {name, "dsh-study-planning", "dsh-study-context-hub"}
    expected = {pin["name"]: pin for pin in pins}
    if (len(rows) != len(expected) or {r[0] for r in rows} != set(expected)
            or expected[name]["version"] != "0.4.10"):
        raise ValueError("global catalog mismatch")
    catalog = json.loads(read(root / "catalog.json"))["plugins"]
    if len(catalog) != len(rows):
        raise ValueError("catalog size")
    for plugin, version, filename, replacement in rows:
        if (not re.fullmatch(r"pp_[a-f0-9]{16}\.tgz", filename)
                or version != expected[plugin]["version"]
                or replacement != (plugin if plugin in replacements else None)):
            raise ValueError("unexpected global replacement")
        url = env["YX_PLATFORM_INTERNAL_BASE_URL"].rstrip("/") + "/internal/plugins/" + filename
        if (sum(entry["name"] == plugin and entry["version"] == version and entry["url"] == url
                for entry in catalog) != 1 or
                hashlib.sha256(read(root / "plugins" / filename)).hexdigest() != expected[plugin]["sha256"]):
            raise ValueError("published plugin mismatch")

    fields = [env[key] for key in ("YX_INSTANCE_CANARY_USER_ID", "YX_DESK_PILOT_TENANT",
                                    "YX_DESK_PILOT_INSTANCE", "YX_DESK_PILOT_SHA256")]
    if not all(re.fullmatch(r"[a-zA-Z0-9_-]+", field) for field in fields):
        raise ValueError("pilot path")
    data = read(root / "desk-pilot" / ("-".join(fields) + ".tgz"))
    if hashlib.sha256(data).hexdigest() != fields[-1]:
        raise ValueError("pilot digest")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        member, = [m for m in tar if m.name == "package/package.json"]
        if not member.isfile() or member.size > 1_048_576:
            raise ValueError("pilot manifest")
        package = json.loads(tar.extractfile(member).read())
        if package["name"] != name:
            raise ValueError("pilot package")
    return package["version"]


def data_mounts(mounts, root, kind):
    parent, = [m for m in mounts if m["Destination"] == root]
    if parent["Type"] != kind or parent["RW"] is not True:
        raise ValueError("unexpected data mount")
    result = []
    for m in mounts:
        target = m["Destination"]
        if target != root and not target.startswith(root + "/"):
            continue
        if m["Type"] not in ("bind", "volume") or type(m["RW"]) is not bool:
            raise ValueError("unexpected mount type")
        source = m["Name"] if m["Type"] == "volume" else m["Source"]
        if not source or (m["Type"] == "bind" and not os.path.isabs(source)):
            raise ValueError("mount source")
        result.append(dict(type=m["Type"], source=source, target=target, read_only=not m["RW"]))
    if len(set(m["target"] for m in result)) != len(result):
        raise ValueError("ambiguous data mount")
    return sorted(result, key=lambda m: m["target"])


def collect(host):
    state = host.inventory()
    classes, stats = host.classify(*state)
    if stats["missing"]:
        raise ValueError("missing volume")
    grants = host.volume_grants(state, classes)
    s, rows, _, _ = state
    scheduler, backend = host.one("spawner"), host.one("study-backend")
    b = host.environ(backend)
    web = host.environ(host.one("web-proxy"))["YX_WEB_PROXY_TOKEN"]
    if not web or web != s["YX_PLATFORM_CONFIG_TOKEN"] or s != host.environ(scheduler):
        raise ValueError("unexpected credential layout")
    users = {r[1]: r[2] for r in rows if r[0] != "destroyed"}
    running = {}
    for g in grants["volumes"]:
        if g["original"] and g["mode"] == "use":
            c = json.loads(host.docker("inspect", g["original"]))[0]
            running[g["original"]] = c["Image"], host.environ(c)
    if s["YX_PLATFORM_DIR"] != "/etc/yx/agent-config" or b["YX_DATA_DIR"] != "/data":
        raise ValueError("unexpected data directories")
    mounts = dict(spawner=data_mounts(scheduler["Mounts"], s["YX_PLATFORM_DIR"], "bind"),
                  backend=data_mounts(backend["Mounts"], "/data", "volume"))
    directory = mounts["spawner"][0]["source"]
    query = """BEGIN READ ONLY;
      SELECT json_build_array(package_name,version,tarball_file,replaces_builtin)
      FROM platform_plugins WHERE enabled ORDER BY created_at; COMMIT;"""
    db = host.one("spawner-pg")
    published = [json.loads(line) for line in host.docker(
        "exec", db["Id"], "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
        "-U", "yx", "-d", "yx_spawner", "-c", query).splitlines()]
    pins = json.loads(Path(__file__).with_name("exp10-plugins.json").read_bytes())
    version = verify_packages(Path(directory), s, published, pins)
    default = host.docker("image", "inspect", s["YX_INSTANCE_IMAGE"], "--format", "{{.Id}}")
    data = snapshot(s, b, grants, users, running, default, version)
    for key, container in [("spawner", scheduler), ("backend", backend)]:
        ep = container["NetworkSettings"]["Networks"]["yx-tenant-net"]
        data[key] = dict(ipv4_address=ep["IPAddress"], mac_address=ep["MacAddress"])
    data["mounts"] = mounts
    data["grantsDigest"] = digest(grants)
    # Compare existing settings without exporting their values. Secret inputs stay on the host.
    data["retained"] = {}
    for service, env in [("spawner", s), ("study-backend", b), ("web-proxy", {"YX_WEB_PROXY_TOKEN": web})]:
        keys = sorted(k for k in env if k.startswith(("YX_", "TENANT_", "LITELLM_", "STUDIO_"))
                      and k not in ("YX_PLATFORM_CONFIG_TOKEN", "YX_INSTANCE_IMAGE",
                                    "YX_INSTANCE_SECCOMP_PROFILE", "YX_DESK_DB"))
        data["retained"][service] = [keys, digest([env[k] for k in keys])]
    return data, grants


def main():
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-dir", type=Path, help="only after write freeze, new private directory")
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location("inventory", Path(__file__).with_name("exp11-volumes.py"))
    host = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(host)
    ref, grants = collect(host)
    if args.private_dir:
        if collect(host) != (ref, grants):
            raise ValueError("inventory changed")
        write_private(args.private_dir, ref, grants)
    print(json.dumps(dict(scope="inventory-only", heldPool=len(ref["heldPool"]),
                          pilotVersion=ref["pilotVersion"], volumes=len(grants["volumes"]))))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("EXP-12 inventory inconsistent or incomplete, do not switch")
