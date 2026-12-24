"""Reproduce the archived 0.4.10 release, independently of the normal packaging flow."""
import gzip
import hashlib
import io
from pathlib import Path
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = ROOT / "plugins/study-material-design"
EXPECTED = {
    "cordis.patch.yml": "e823b6a61c7623de668ad9c370688cdca621762d8f6b667838ec9ef23d86dc7f",
    "lib/client.js": "02e0de2de6fd104cfd17b4b0be413a39155663af6aa25e37fe2c4063db66f50e",
    "lib/index.js": "54f2b4b02e87728e652d9d5c482b68f990aa1c5997bdf8784c3b5ef0c4bc1380",
    "package.json": "16b83dafc32ca6e2dccc8dfeb1d2460448cc5e5224c35a0907f608fac2689e06",
    "skills/yanxue-material-design/SKILL.md": "b63850d12ad89b519bc941ef9a55f74ff33f10c93a2a4649a746e0e30abc52da",
}
DIGEST = "1687294a84f50fd3597a6ca16d6d392268a0fd90411b835fa204a75e49a42bdd"


def main():
    subprocess.run(["npm", "run", "build"], cwd=PLUGIN, check=True)
    buf = io.BytesIO()
    with gzip.GzipFile("material-0410.tgz", "wb", compresslevel=9, fileobj=buf, mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as out:
            for name, digest in EXPECTED.items():
                data = (PLUGIN / name).read_bytes()
                if name == "lib/client.js":
                    # The original 0.4.8 assembly left one blank line after BannerStudio.
                    boundary = b"\n\t\t// src/client/studio/StudioSlots.tsx\n"
                    if data.count(boundary) != 1:
                        raise ValueError("StudioSlots boundary changed")
                    data = data.replace(boundary, b"\n" + boundary)
                if hashlib.sha256(data).hexdigest() != digest:
                    raise ValueError(f"0.4.10 content mismatch in {name}")
                info = tarfile.TarInfo("package/" + name)
                info.size = len(data)
                out.addfile(info, io.BytesIO(data))
    payload = buf.getvalue()
    if hashlib.sha256(payload).hexdigest() != DIGEST:
        raise ValueError("All members match, but compressed archive differs. Check Python/zlib.")
    target = ROOT / "dist/material-design/dsh-study-material-design-0.4.10.tgz"
    target.parent.mkdir(exist_ok=True, parents=True)
    target.write_bytes(payload)
    subprocess.run(["node", "--input-type=module", "-e", """
      import {inspectPluginTarballDetails} from './services/spawner/src/platform/plugin-package.ts'
      import {readFileSync} from 'node:fs'
      const p = inspectPluginTarballDetails(readFileSync(process.argv[1]))
      if(p.packageName !== 'dsh-study-material-design' || p.version !== '0.4.10') throw Error('bad package')
    """, str(target)], cwd=ROOT, check=True)
    print(DIGEST, target.name)


if __name__ == "__main__":
    main()
