#!/usr/bin/env python3
import importlib.util
import json
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("staging", root / "webos-starfish/PREPARE-STAGING.py")
staging = importlib.util.module_from_spec(spec)
spec.loader.exec_module(staging)
original = {f: (root / f).read_bytes() for f in staging.FILES}
assert json.loads(original["appinfo.json"])["id"] == staging.OLD_ID
with tempfile.TemporaryDirectory() as tmp:
    dst = Path(tmp)
    for f in staging.FILES:
        p = dst / f
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(original[f])
    (dst / ".git").mkdir()
    try:
        staging.prepare(dst)
    except ValueError:
        pass
    else:
        raise AssertionError("staging must refuse a checkout")
    (dst / ".git").rmdir()
    staging.prepare(dst)
    assert json.loads((dst / "appinfo.json").read_text())["id"] == staging.APP_ID
    assert json.loads((dst / "appinfo.json").read_text())["title"] == staging.TITLE
    assert json.loads((dst / "services/services.json").read_text())["id"] == staging.APP_ID + ".service"
    assert all("org.litefin.phase4" not in (dst / f).read_text() for f in staging.FILES)
    assert all((root / f).read_bytes() == original[f] for f in staging.FILES)
print("PASS: isolated experimental staging; ordinary app untouched")
