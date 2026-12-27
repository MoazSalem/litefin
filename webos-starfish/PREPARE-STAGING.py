#!/usr/bin/env python3
"""Set the experimental webOS identity in a disposable git-archive tree."""
import json
import sys
from pathlib import Path

OLD_ID = "org.litefin.app"
APP_ID = "org.litefin.starfish"
TITLE = "Litefin Starfish"
FILES = (
    "appinfo.json", "services/package.json", "services/services.json",
    "services/service.js", "src/api/ApiClient.js", "src/index.js",
    "src/webos/WebOSAdapter.js", "src/webos/LaunchTargetManager.js",
)

def prepare(root: Path):
    if (root / ".git").exists():
        raise ValueError("Refusing to alter a Git checkout; use a disposable git archive")
    original = {name: (root / name).read_text(encoding="utf-8") for name in FILES}
    app = json.loads(original["appinfo.json"])
    if app["id"] != OLD_ID:
        raise ValueError("Expected the ordinary Litefin app ID in the source archive")
    changed = {name: text.replace(OLD_ID, APP_ID) for name, text in original.items()}
    app["id"] = APP_ID
    app["title"] = TITLE
    changed["appinfo.json"] = json.dumps(app, indent=4, ensure_ascii=False) + "\n"
    sid = APP_ID + ".service"
    manifest = json.loads(changed["services/services.json"])
    if manifest["id"] != sid or [entry["name"] for entry in manifest["services"]] != [sid]:
        raise ValueError("Unexpected background service identity")
    if json.loads(changed["services/package.json"])["name"] != sid:
        raise ValueError("Background package identity mismatch")
    for name in ("src/index.js", "src/api/ApiClient.js"):
        if sid not in changed[name]:
            raise ValueError(f"Missing background service endpoint in {name}")
    for name in FILES:
        (root / name).write_text(changed[name], encoding="utf-8")
    print(f"Experimental staging identity: {APP_ID} ({TITLE})")

if __name__ == "__main__":
    prepare(Path(sys.argv[1]).resolve())
