import json
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEPENDENCY_LICENSES = "assets/THIRD_PARTY_LICENSES.md"


def pack(scene, directory: Path, dist: Path, tmp: Path):
    """Bundle the standalone player, license notices and published scene assets."""
    manifest = json.loads((dist / ".vite/manifest.json").read_text())
    files = set()

    def visit(entry):
        spec = manifest[entry]
        if spec["file"] in files:
            return
        files.add(spec["file"])
        files.update(spec.get("css", []))
        files.update(spec.get("assets", []))
        for child in spec.get("imports", []) + spec.get("dynamicImports", []):
            visit(child)

    visit("player.html")
    with tempfile.NamedTemporaryFile(suffix=".zip", dir=tmp, delete=False) as temp:
        archive = Path(temp.name)
    try:
        with zipfile.ZipFile(archive, "w", allowZip64=True) as z:
            z.write(dist / "player.html", "index.html")
            for notice in ("LICENSE", "NOTICE"):
                z.write(ROOT / notice, notice)
            z.write(dist / DEPENDENCY_LICENSES, DEPENDENCY_LICENSES)
            for name in sorted(files):
                z.write(dist / name, name)
            z.writestr("scene.json", json.dumps(scene, ensure_ascii=False))
            for folder in ("images", "geometry", "tiles"):
                for file in (directory / folder).rglob("*"):
                    if file.is_file():
                        z.write(file, file.relative_to(directory))
        return archive
    except BaseException:
        archive.unlink(missing_ok=True)
        raise
