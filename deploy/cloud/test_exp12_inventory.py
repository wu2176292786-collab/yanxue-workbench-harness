import json
import tempfile
import unittest
from pathlib import Path

from exp12_inventory import write_private


class CutoverEvidence(unittest.TestCase):
    def test_creates_separate_read_only_inputs_without_overwriting_previous_ones(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root) / "inventory"
            reference = {"heldPool": ["inst_0123456789abcdef"]}
            grants = {"owner": "drill", "volumes": []}
            write_private(target, reference, grants)
            self.assertEqual(target.stat().st_mode & 0o777, 0o700)
            for name, expected in [("reference", reference), ("grants", grants)]:
                path = target / (name + ".json")
                self.assertEqual(path.stat().st_mode & 0o777, 0o400)
                self.assertEqual(json.loads(path.read_text()), expected)
            with self.assertRaises(FileExistsError):
                write_private(target, {}, {})
            self.assertEqual(json.loads((target / "reference.json").read_text()), reference)

    def test_only_the_exact_bound_path_and_verified_global_replacement_are_eligible(self):
        import hashlib
        import io
        import tarfile
        from exp12_inventory import verify_packages
        with tempfile.TemporaryDirectory() as parent:
            root = Path(parent).resolve()
            (root / "desk-pilot").mkdir()
            (root / "plugins").mkdir()
            name = "dsh-study-material-design"
            buf = io.BytesIO()
            manifest = json.dumps({"name": name, "version": "0.4.17"}).encode()
            with tarfile.open(fileobj=buf, mode="w:gz") as archive:
                member = tarfile.TarInfo("package/package.json")
                member.size = len(manifest)
                archive.addfile(member, io.BytesIO(manifest))
            sha = hashlib.sha256(buf.getvalue()).hexdigest()
            env = {"YX_INSTANCE_CANARY_USER_ID":"u_123456789012","YX_DESK_PILOT_TENANT":"t_0123456789abcdef",
                   "YX_DESK_PILOT_INSTANCE":"inst_1123456789abcdef","YX_DESK_PILOT_SHA256":sha,
                   "YX_PLATFORM_INTERNAL_BASE_URL":"http://scheduler"}
            expected = root / "desk-pilot" / f"u_123456789012-t_0123456789abcdef-inst_1123456789abcdef-{sha}.tgz"
            wrong = expected.with_name("another-instance.tgz")
            wrong.write_bytes(buf.getvalue())
            package = "pp_0123456789abcdef.tgz"
            (root / "plugins" / package).write_bytes(b"shared")
            entry = dict(name=name, version="0.4.10", url="http://scheduler/internal/plugins/" + package)
            (root / "catalog.json").write_text(json.dumps({"plugins":[entry]}))
            rows = [[name, "0.4.10", package, name]]
            pins = [dict(name=name, version="0.4.10", sha256=hashlib.sha256(b"shared").hexdigest())]

            def check():
                return verify_packages(root, env, rows, pins)
            with self.assertRaises((ValueError, OSError)):
                check()
            expected.symlink_to(wrong)
            with self.assertRaises(ValueError):
                check()
            expected.unlink()
            expected.write_bytes(wrong.read_bytes())
            self.assertEqual(check(), "0.4.17")
            for index, value in [(1,"0.4.17"),(3,None)]:
                original = rows[0][index]
                rows[0][index] = value
                with self.assertRaises(ValueError):
                    check()
                rows[0][index] = original
            (root / "plugins" / package).write_bytes(b"wrong")
            with self.assertRaises(ValueError):
                check()
            (root / "plugins" / package).write_bytes(b"shared")
            (root / "catalog.json").write_text(json.dumps({"plugins":[entry,entry]}))
            with self.assertRaises(ValueError):
                check()

    def test_inventory_binds_real_volume_name_and_writable_platform_path(self):
        from exp12_inventory import data_mounts
        platform = "/etc/yx/agent-config"
        bind = dict(Type="bind", Source="/host/platform", Destination=platform, RW=True)
        volume = dict(Type="volume", Name="original", Source="/host/docker/data", Destination="/data", RW=True)
        self.assertEqual(data_mounts([bind], platform, "bind"), [
            dict(type="bind", source="/host/platform", target=platform, read_only=False)])
        self.assertEqual(data_mounts([volume], "/data", "volume"), [
            dict(type="volume", source="original", target="/data", read_only=False)])
        for mounts in ([], [volume, volume], [dict(volume, RW=False)], [dict(volume, Type="bind")]):
            with self.assertRaises(ValueError):
                data_mounts(mounts, "/data", "volume")

    def test_active_user_requires_original_image_pilot_identity_and_separate_catalog(self):
        from exp12_inventory import snapshot
        active = "inst_0123456789abcdef"
        held = "inst_0123456789abcdee"
        grants = {"owner": "yx-cloud", "volumes": [
            dict(instance=active, image="canary", tenant="tenant", mode="use", original="active"),
            dict(instance=held, image="default", tenant=None, mode="hold", original="pool"),
            dict(instance="retired", image="default", tenant=None, mode="hold", original=None),
        ]}
        s = dict(YX_INSTANCE_CANARY_USER_ID="user", YX_INSTANCE_CANARY_IMAGE_ID="canary",
                 YX_STUDENT_A5_PILOT_USER_ID="user", YX_DESK_PILOT_TENANT="tenant",
                 YX_DESK_PILOT_INSTANCE=active, YX_DESK_PILOT_SHA256="digest",
                 YX_DESK_PILOT_TOKEN="pilot-read", YX_PLATFORM_CONFIG_TOKEN="old-web")
        b = {k:s[k] for k in ("YX_DESK_PILOT_INSTANCE","YX_DESK_PILOT_TENANT")}
        running = {"active": ("canary", {"YX_PLATFORM_CONFIG_TOKEN":"pilot-read",
                                         "YX_WEB_PROXY_TOKEN":"old-web"})}
        args = (s, b, grants, {active:"user"}, running, "default", "0.4.17")
        ref = snapshot(*args)
        self.assertEqual(ref["heldPool"], [held])
        self.assertNotIn("pilot-read", json.dumps(ref))
        for bad in [
            {**s, "YX_INSTANCE_CANARY_IMAGE_ID":"changed"},
            {**s, "YX_DESK_PILOT_TENANT":"other"},
            {**s, "YX_STUDENT_A5_PILOT_USER_ID":"other"},
            {**s, "YX_DESK_PILOT_TOKEN":"old-web"},
        ]:
            with self.assertRaises(ValueError):
                snapshot(bad, *args[1:])
        with self.assertRaises(ValueError):
            snapshot(s, b, grants, {active:"other"}, *args[4:])
        grants["volumes"][1]["image"] = "canary"
        with self.assertRaises(ValueError):
            snapshot(*args)


if __name__ == "__main__":
    unittest.main()
