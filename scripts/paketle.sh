#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 - <<'PY'
import json
import pathlib
import tempfile
import zipfile

root = pathlib.Path("extension")
dist = pathlib.Path("dist")
dist.mkdir(exist_ok=True)
manifest = json.loads((root / "manifest.json").read_text())
target = dist / ("video-indirici-" + manifest["version"] + ".zip")
with tempfile.TemporaryDirectory(dir=dist) as work:
    archive = pathlib.Path(work) / "extension.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as out:
        for src in sorted(root.rglob("*")):
            rel = src.relative_to(root)
            if any(p.startswith(".") or p in ("dev", "tests") for p in rel.parts):
                continue
            if src.is_file() and src.suffix.lower() != ".md":
                out.write(src, rel)
    with zipfile.ZipFile(archive) as package:
        if package.testzip() or json.loads(package.read("manifest.json")) != manifest:
            raise ValueError("ZIP manifest doğrulaması başarısız")
        tr, en = [json.loads(package.read(f"_locales/{lang}/messages.json")) for lang in ("tr", "en")]
        if tr.keys() != en.keys() or any(len(c["appDescription"]["message"]) > 132 for c in (tr, en)):
            raise ValueError("Dil katalogları geçersiz")
        for path in [manifest["background"]["service_worker"], manifest["action"]["default_popup"],
                     *manifest["icons"].values(), *(s for entry in manifest["content_scripts"] for s in entry["js"])]:
            package.getinfo(path)
    archive.replace(target)
print(target)
PY
