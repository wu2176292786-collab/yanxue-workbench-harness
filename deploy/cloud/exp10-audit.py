"""Read-only host checks for the EXP-10 rollout. Prints counts and gates only."""
import json
import subprocess
import sys


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=20,
                                   stderr=subprocess.DEVNULL).strip()


def service(name):
    ids = docker("ps", "-q", "--filter", "label=com.docker.compose.service=" + name).split()
    if len(ids) != 1:
        raise ValueError("ambiguous service")
    return json.loads(docker("inspect", ids[0]))[0]


def env(container):
    return dict(line.split("=", 1) for line in container["Config"]["Env"])


def audit():
    spawner = service("spawner")
    backend = service("study-backend")
    database = service("spawner-pg")
    project = spawner["Config"]["Labels"]["com.docker.compose.project"]
    if not project or any(c["Config"]["Labels"]["com.docker.compose.project"] != project
                          for c in [backend, database]):
        raise ValueError("project mismatch")
    s, b = env(spawner), env(backend)
    sql = """BEGIN READ ONLY;
        SELECT json_build_array(i.id, i.volume_name, i.tenant_id, i.user_id,
           EXISTS (SELECT 1 FROM users u WHERE u.id=i.user_id AND u.tenant_id=i.tenant_id))
        FROM instances i WHERE i.volume_name IS NOT NULL AND i.status <> 'destroyed';
        COMMIT;"""
    rows = docker("exec", database["Id"], "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                  "-U", "yx", "-d", "yx_spawner", "-c", sql).splitlines()
    names = [name for name in docker("volume", "ls", "-q").splitlines()
             if name.startswith(("yx-tenant-", "yx-prewarm-")) and name.endswith("-data")]
    volumes = json.loads(docker("volume", "inspect", *names)) if names else []
    seen = set()
    invalid = 0
    for line in rows:
        instance, name, tenant, user, matched = json.loads(line)
        pool = name == f"yx-prewarm-{instance}-data"
        bound = tenant and user and matched and (pool or name == f"yx-tenant-{tenant}-data")
        if not (bound or (not user and not tenant and pool)) or name in seen or name not in names:
            invalid += 1
        seen.add(name)
    owner = s.get("YX_INSTANCE_OWNER") or "yx-cloud"
    owners = [(v.get("Labels") or {}).get("yx.spawner.owner") for v in volumes]
    legacy = owners.count(None)
    proxy = docker("ps", "-q", "--filter", "label=com.docker.compose.service=docker-api-proxy",
                   "--filter", "label=com.docker.compose.project=" + project).split()
    raw = any(m["Destination"].endswith("/docker.sock") or m["Source"].endswith("/docker.sock")
              for m in spawner["Mounts"])
    gates = {
        "proxy_channel": len(proxy) == 1 and not raw and s.get("DOCKER_HOST") == "tcp://docker-api-proxy:2375",
        "volume_bindings": not invalid and set(names) == seen,
        "explicit_volume_owners": all(label == owner for label in owners),
        "tenant_auth": b.get("TENANT_AUTH_MODE") == "required" and all(
            s.get(key) and s[key] == b.get(target)
            for key, target in [("YX_BROWSER_PROOF_KEY", "YX_BROWSER_PROOF_KEY"),
                                ("YX_TENANT_TOKEN_SECRET", "TENANT_TOKEN_SECRET")]),
        "pilot_free": not any([b.get("YX_DESK_PILOT_TENANT"), b.get("YX_DESK_PILOT_INSTANCE"),
                               b.get("YX_STUDENT_A5_DRAFT_TENANT"), s.get("YX_STUDENT_A5_PILOT_USER_ID")]),
        "runsc": "runsc" in json.loads(docker("info", "--format", "{{json .Runtimes}}")),
    }
    print(json.dumps(dict(scope="host-inventory-only", gates=gates, volumes=len(names),
                          rows=len(rows), legacy=legacy, unmatched=len(set(names)-seen),
                          invalid=invalid, raw_socket=raw, proxies=len(proxy))))
    return 0 if all(gates.values()) else 1


if __name__ == "__main__":
    try:
        sys.exit(audit())
    except Exception:
        sys.exit("EXP-10 audit incomplete, do not switch")
