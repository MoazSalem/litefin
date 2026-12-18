#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Reproduce Phase3C2's HTTP/TCP variant without changing the original kit or cache.
set -euo pipefail
cd "$(dirname "$0")"
BASE="$PWD/phase3d-reference/tools"
PREFIX="${FFMPEG_PREFIX:-$HOME/Litefin-Integrated-ffmpeg/phase3c2-http}"
TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT
cp "$BASE/common.sh" "$TMP/"
python3 - "$BASE/build-ffmpeg.sh" "$TMP/build-ffmpeg.sh" <<'PY'
from pathlib import Path
import sys
s=Path(sys.argv[1]).read_text()
for old,new in [('--disable-network','--enable-network'),('--enable-protocol=file','--enable-protocol=file,http,tcp')]:
    assert s.count(old)==1, 'Unexpected FFmpeg build script'
    s=s.replace(old,new)
Path(sys.argv[2]).write_text(s)
PY
bash "$TMP/build-ffmpeg.sh" arm "$PREFIX"
