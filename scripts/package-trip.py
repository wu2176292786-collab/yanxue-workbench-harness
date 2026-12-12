"""Build and test the exact archive consumed by the platform. Python 3.10+."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugins/study-trip-workflow"
DIST = ROOT / "dist/trip"


def package():
    manifest = json.loads((PLUGIN / "package.json").read_text())
    name = f"{manifest['name']}-{manifest['version']}"
    sources = {"package.json": PLUGIN / "package.json"}
    for entry in manifest["files"]:
        if entry == "references":
            domain = ROOT / "plugins/study-manual/references/domain"
            files = ["index.json", *(item["file"] for item in json.loads((domain / "index.json").read_text()))]
            for filename in files:
                sources["references/domain/" + filename] = domain / filename
            continue
        src = PLUGIN / entry
        if not src.exists():
            raise FileNotFoundError(src)
        for file in src.rglob("*") if src.is_dir() else [src]:
            if file.is_file() and not file.name.startswith("."):
                sources[file.relative_to(PLUGIN).as_posix()] = file
    with tempfile.TemporaryDirectory() as work:
        work = Path(work)
        archive = work / (name + ".tgz")
        with archive.open("wb") as out, gzip.GzipFile(filename="", fileobj=out, mode="wb", mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as tar:
                for rel, src in sorted(sources.items()):
                    data = src.read_bytes()
                    info = tarfile.TarInfo("package/" + rel)
                    info.size = len(data)
                    tar.addfile(info, io.BytesIO(data))
        # Use the platform's own package reader before exercising the extracted code.
        subprocess.run(["node", "--input-type=module", "-e", """
          import {inspectPluginTarballDetails} from './services/spawner/src/platform/plugin-package.ts'
          import {readFileSync} from 'node:fs'
          const pkg = inspectPluginTarballDetails(readFileSync(process.argv[1]))
          if (pkg.packageName + '-' + pkg.version !== process.argv[2]) throw Error('wrong package')
        """, str(archive), name], cwd=ROOT, check=True)
        with tarfile.open(archive) as tar:
            for rel, src in sources.items():
                data = tar.extractfile("package/" + rel).read()
                if data != src.read_bytes():
                    raise ValueError(f"archive mismatch: {rel}")
                target = work / "package" / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
        extracted = work / "package"
        shutil.copytree(PLUGIN / "test", extracted / "test")
        deps = PLUGIN / "node_modules"
        if not deps.exists():
            deps = ROOT / "plugins/study-agent-guard/node_modules"
        (extracted / "node_modules").symlink_to(deps.resolve(), target_is_directory=True)
        tests = sorted((extracted / "test").glob("*.test.mjs"))
        if not tests:
            raise RuntimeError("missing trip tests")
        subprocess.run(["node", "--test", *tests], cwd=extracted, check=True)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        DIST.mkdir(parents=True, exist_ok=True)
        out = DIST / f"{name}-{digest[:12]}.tgz"
        shutil.copyfile(archive, out)
        out.with_suffix(".tgz.sha256").write_text(f"{digest}  {out.name}\n")
        print(out)


if __name__ == "__main__":
    package()
