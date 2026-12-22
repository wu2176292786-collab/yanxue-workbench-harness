"""Package the read-only guide and verify the extracted runtime. Python 3.10+."""
import os
import gzip
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[3]
PLUGIN = ROOT / "plugins/study-ontology"
DIST = ROOT / "dist/ontology"


def package():
    manifest = json.loads((PLUGIN / "package.json").read_text())
    name = f"{manifest['name']}-{manifest['version']}"
    files = ["package.json", "cordis.patch.yml", "lib/index.js", "lib/client.js",
             "src/snapshot.json", "skills/yanxue-ontology/SKILL.md"]
    sources = {rel: PLUGIN / rel for rel in files}
    # Keep the smoke test below the plugin so Node resolves the same dsh peer dependencies.
    with tempfile.TemporaryDirectory(dir=PLUGIN) as work:
        work = Path(work)
        archive = work / (name + ".tgz")
        with archive.open("wb") as out, gzip.GzipFile(filename="", fileobj=out, mode="wb", mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as tar:
                for rel, src in sorted(sources.items()):
                    data = src.read_bytes()
                    info = tarfile.TarInfo("package/" + rel)
                    info.size = len(data)
                    tar.addfile(info, io.BytesIO(data))
        # Use the platform's own package reader before trusting the archive.
        subprocess.run(["node", "--input-type=module", "-e", """
          import {inspectPluginTarballDetails} from './services/spawner/src/platform/plugin-package.ts'
          import {readFileSync} from 'node:fs'
          const pkg = inspectPluginTarballDetails(readFileSync(process.argv[1]))
          if (pkg.packageName + '-' + pkg.version !== process.argv[2]) throw Error('wrong package: ' + pkg.packageName + '-' + pkg.version)
        """, str(archive), name], cwd=ROOT, check=True)
        with tarfile.open(archive) as tar:
            for rel, src in sources.items():
                data = tar.extractfile("package/" + rel).read()
                if data != src.read_bytes():
                    raise ValueError(f"archive mismatch: {rel}")
                extracted = work / "package" / rel
                extracted.parent.mkdir(parents=True, exist_ok=True)
                extracted.write_bytes(data)
        env = {**os.environ, "GUIDE_PACKAGE": str(work / "package")}
        subprocess.run(["npm", "test"], cwd=PLUGIN, env=env, check=True)
        subprocess.run(["npm", "run", "test:panel"], cwd=PLUGIN, env=env, check=True)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        DIST.mkdir(parents=True, exist_ok=True)
        out = DIST / f"{name}-{digest[:12]}.tgz"
        shutil.copyfile(archive, out)
        out.with_suffix(".tgz.sha256").write_text(f"{digest}  {out.name}\n")
        print(out)


if __name__ == "__main__":
    package()
