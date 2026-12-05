"""Package the loadable extension with stable paths, dates and permissions."""
from pathlib import Path
import json
import zipfile

ROOT = Path(__file__).resolve().parent.parent
VERSION = json.loads((ROOT / "manifest.json").read_text())["version"]
OUTPUT = ROOT / "release" / f"videotune-{VERSION}.zip"
FILES = [ROOT / name for name in ["manifest.json", "LICENSE", "README.md", "PRIVACY.md", "CONTRIBUTING.md", "THIRD_PARTY_NOTICES.md",
                                  "Update VideoTune.command", "Update VideoTune.bat"]]
# Double-clicked or run by the shell, so they keep their executable bit.
EXECUTABLE = {"Update VideoTune.command", "update/update.sh"}
for directory in ["src", "icons", "update"]:
    FILES.extend(path for path in (ROOT / directory).rglob("*") if path.is_file() and path.name != ".DS_Store")
OUTPUT.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(OUTPUT, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path in sorted(FILES):
        if path.is_symlink() or any(part.startswith(".") for part in path.relative_to(ROOT).parts):
            raise ValueError(f"Unexpected package file: {path.relative_to(ROOT)}")
        info = zipfile.ZipInfo(path.relative_to(ROOT).as_posix(), (2026, 1, 1, 0, 0, 0))
        info.create_system = 3
        mode = 0o755 if path.relative_to(ROOT).as_posix() in EXECUTABLE else 0o644
        info.external_attr = (0o100000 | mode) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, path.read_bytes(), compresslevel=9)
with zipfile.ZipFile(OUTPUT) as archive:
    assert archive.testzip() is None
print(OUTPUT)
