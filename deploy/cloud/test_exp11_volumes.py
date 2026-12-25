import importlib.util
import json
import os
import secrets
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import jwt

spec = importlib.util.spec_from_file_location(
    "audit", Path(__file__).with_name("exp11-volumes.py")
)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
inst = "inst_0123456789abcdef"
tenant = "t_0123456789abcdef"
volume = f"yx-tenant-{tenant}-data"
warm = f"yx-prewarm-{inst}-data"


class Classification(unittest.TestCase):
    def classify(
        self,
        row,
        name=volume,
        proof=(tenant, inst, False),
        mounts=None,
        owner=None,
        duplicate=False,
    ):
        path = "/var/lib/docker/volumes/" + name + "/_data"
        v = {
            "Mountpoint": path,
            "Driver": "local",
            "Labels": {"yx.spawner.owner": owner},
        }
        if len(row) == 8:
            row = [*row, False]
        rows = [row]
        if duplicate:
            rows.append(row)
        with (
            patch.object(audit, "signed_owner", return_value=proof),
            patch.object(os.path, "isdir", return_value=True),
            patch.object(os.path, "realpath", side_effect=lambda p: p),
        ):
            result, stats = audit.classify({}, rows, {name: v}, {name: mounts or []})
        self.assertNotIn(tenant, json.dumps(stats))
        return result[name]

    def test_bound_volume(self):
        row = ["stopped", inst, "u", tenant, volume, None, True, "active"]
        self.assertEqual(self.classify(row), "tenant")
        self.assertEqual(self.classify(row, proof=None), "no_receipt")
        self.assertEqual(
            self.classify(row, proof=("other", inst, True)), "receipt_mismatch"
        )
        self.assertEqual(
            self.classify(row, proof=(tenant, "other", False)), "receipt_mismatch"
        )
        self.assertEqual(self.classify(row, owner="other"), "foreign")
        self.assertEqual(self.classify(row, duplicate=True), "ambiguous")
        row[6] = False
        self.assertEqual(self.classify(row), "binding_conflict")

    def test_unsafe_attribution_is_not_a_grant(self):
        row = ["destroyed", inst, None, None, warm, None, False, None, True]
        self.assertEqual(self.classify(row, warm, None), "unresolved")
        row = ["stopped", inst, "u", tenant, volume, None, True, "unknown"]
        self.assertEqual(self.classify(row), "binding_conflict")
        row[0], row[7] = "ready", "disabled"
        self.assertEqual(self.classify(row), "binding_conflict")

    @patch.object(audit, "docker", return_value="sha256:" + "a" * 64)
    def test_only_active_verified_users_receive_mount_rights(self, docker):
        row = ["stopped", inst, "u", tenant, warm, None, True, "active", True]
        vol = {"CreatedAt": "2026-12-25T01:02:03Z", "Labels": None}
        env = {"YX_INSTANCE_IMAGE":"yx-harness:original"}
        state = (env, [row], {warm: vol}, {warm: []})
        manifest = audit.volume_grants(state, {warm: "adopted"})
        self.assertEqual(manifest["volumes"], [{
            "volume": warm, "instance": inst, "tenant": tenant, "mode": "use",
            "created": vol["CreatedAt"], "original": None, "image": "sha256:" + "a" * 64,
        }])
        pin = "sha256:" + "b" * 64
        env.update(YX_INSTANCE_CANARY_USER_ID="u", YX_INSTANCE_CANARY_IMAGE_ID=pin,
                   YX_DESK_PILOT_INSTANCE=inst, YX_DESK_PILOT_TENANT=tenant, YX_STUDENT_A5_PILOT_USER_ID="u")
        self.assertEqual(audit.volume_grants(state, {warm:"adopted"})["volumes"][0]["image"], pin)
        for key in ("YX_INSTANCE_CANARY_USER_ID","YX_DESK_PILOT_INSTANCE","YX_DESK_PILOT_TENANT",
                    "YX_STUDENT_A5_PILOT_USER_ID", "YX_INSTANCE_CANARY_IMAGE_ID"):
            with self.assertRaises(ValueError):
                audit.volume_grants(({**env, key:"wrong"}, *state[1:]), {warm:"adopted"})
        row[7] = "disabled"
        self.assertEqual(audit.volume_grants(state, {warm: "adopted"})["volumes"][0]["mode"], "hold")
        with self.assertRaises(ValueError):
            audit.volume_grants(state, {warm: "receipt_mismatch"})
        state[1].append(["stopped", "inst_fedcba9876543210", "u", tenant, volume, None, True, "active", True])
        state[2][volume] = vol
        state[3][volume] = []
        with self.assertRaises(ValueError):
            audit.volume_grants(state, {warm: "adopted", volume: "tenant"})

    def test_pool(self):
        row = ["prewarmed", inst, None, None, warm, "id", False, None]
        labels = {
            "yx.instance-id": inst,
            "yx.prewarm": "true",
            "yx.spawner.managed": "true",
        }
        mounts = [("id", "/data", labels, True)]
        self.assertEqual(self.classify(row, warm, None, mounts), "pool")
        self.assertEqual(self.classify(row, warm, None, mounts * 2), "duplicate_mount")
        self.assertEqual(self.classify(row, warm, mounts=mounts), "receipt_mismatch")
        labels["yx.tenant-id"] = tenant
        self.assertEqual(self.classify(row, warm, None, mounts), "mount_conflict")

    def test_shared_run_rejected_before_mount(self):
        with (
            patch.object(os, "readlink", side_effect=["isolated", "host"]),
            patch.object(os.path, "ismount", return_value=True),
            patch.object(audit, "run", side_effect=[b"private", b"shared"]) as command,
        ):
            with self.assertRaisesRegex(RuntimeError, "propagate"):
                audit.rehearse(None, {})
            self.assertEqual(command.call_args.args[-1], "/run")

    def test_retired(self):
        row = ["destroyed", inst, None, None, warm, None, False, None]
        self.assertEqual(self.classify(row, warm, None), "quarantine")
        self.assertEqual(self.classify(row, warm), "unresolved")
        self.assertEqual(
            self.classify(row, warm, None, [("old", "/data", {}, False)]), "unresolved"
        )

        row[2] = "former-user"
        self.assertEqual(self.classify(row, warm, None), "unresolved")

    def test_stopped_and_live_expiry(self):
        row = ["stopped", inst, "u", tenant, volume, None, True, "active"]
        self.assertEqual(self.classify(row, proof=(tenant, inst, True)), "tenant")
        row[0] = "ready"
        self.assertEqual(self.classify(row, proof=(tenant, inst, True)), "expired_live")
        row[0] = "creating"
        self.assertEqual(self.classify(row), "transitional")

    def test_adopted(self):
        row = ["ready", inst, "u", tenant, warm, "id", True, "active"]
        labels = {
            "yx.instance-id": inst,
            "yx.prewarm": "true",
            "yx.spawner.managed": "true",
        }
        mounts = [("id", "/data", labels, True)]
        self.assertEqual(self.classify(row, warm, mounts=mounts), "adopted")
        labels["yx.adopted-tenant-id"] = "different"
        self.assertEqual(self.classify(row, warm, mounts=mounts), "mount_conflict")

    def test_receipt_is_for_attribution_only(self):
        secret = secrets.token_hex(32)
        env = {
            "YX_TENANT_TOKEN_SECRET": secret,
            "YX_TENANT_TOKEN_ISSUER": "issuer",
            "YX_TENANT_TOKEN_AUDIENCE": "audience",
        }
        now = int(time.time())
        claims = {
            "iss": "issuer",
            "aud": "audience",
            "sub": tenant,
            "inst": inst,
            "exp": now - 5,
            "nbf": now - 90,
            "iat": now - 90,
        }
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(os, "O_NOATIME", 0, create=True),
        ):
            p = Path(tmp) / "tenant" / "token"
            p.parent.mkdir()
            p.write_text(jwt.encode(claims, secret, algorithm="HS256"))
            p.chmod(0o400)
            self.assertEqual(audit.signed_owner(tmp, env), (tenant, inst, True))
            with self.assertRaises(jwt.InvalidTokenError):
                audit.signed_owner(
                    tmp, {**env, "YX_TENANT_TOKEN_SECRET": secrets.token_hex(32)}
                )
            p.unlink()
            p.symlink_to("missing")
            with self.assertRaises(OSError):
                audit.signed_owner(tmp, env)


if __name__ == "__main__":
    unittest.main()
