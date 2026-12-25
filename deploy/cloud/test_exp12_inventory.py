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

    def test_active_user_requires_original_image_pilot_identity_and_separate_catalog(self):
        from exp12_inventory import snapshot
        active = "inst_0123456789abcdef"
        held = "inst_0123456789abcdee"
        grants = {"owner": "yx-cloud", "volumes": [
            dict(instance=active, tenant="tenant", mode="use", original="active"),
            dict(instance=held, tenant=None, mode="hold", original="pool"),
            dict(instance="retired", tenant=None, mode="hold", original=None),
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


if __name__ == "__main__":
    unittest.main()
