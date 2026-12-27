#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
NDK="${WEBOS_NDK:-$HOME/webos-ndk/arm-webos-linux-gnueabi_sdk-buildroot}"
FF="${FFMPEG_PREFIX:-$HOME/Litefin-Integrated-ffmpeg/phase3c2-http}"
[[ -f "$NDK/share/buildroot/toolchainfile.cmake" ]] || { echo "NDK not found: $NDK" >&2; exit 1; }
[[ -f "$FF/include/libavformat/avformat.h" ]] || { echo "FFmpeg headers not found: $FF" >&2; exit 1; }
export PATH="$NDK/bin:$HOME/.cargo/bin:$PATH"
command -v cargo >/dev/null
READELF="$NDK/bin/arm-webos-linux-gnueabi-readelf"
BUILD=$(mktemp -d "$HOME/litefin-phase4.XXXXXX")
trap 'rm -rf -- "$BUILD"' EXIT
mkdir -p "$BUILD/runtime" "$ROOT/service/lib" "$ROOT/service/licenses"
for lib in avformat avcodec swresample avutil; do
    f="$FF/lib/lib${lib}-wnk.so"
    [[ -f "$f" ]] || { echo "Missing $f" >&2; exit 1; }
    name=$("$READELF" -d "$f" | sed -n 's/.*(SONAME).*\[\([^]]*\)\].*/\1/p')
    [[ "$name" =~ ^lib${lib}-wnk\.so\.[0-9]+$ ]]
    "$READELF" -h "$f" | grep -q 'Machine:.*ARM'
    cp -L "$f" "$BUILD/runtime/$name"
done
cmake -S "$ROOT" -B "$BUILD" -DCMAKE_TOOLCHAIN_FILE="$NDK/share/buildroot/toolchainfile.cmake" -DCMAKE_BUILD_TYPE=Release -DFFMPEG_PREFIX="$FF"
cmake --build "$BUILD" -j "${JOBS:-2}"
"$READELF" -h "$BUILD/starfish-probe" | grep -q 'Machine:.*ARM'
"$READELF" -d "$BUILD/starfish-probe" > "$BUILD/dynamic.txt"
grep -Fq '$ORIGIN/lib' "$BUILD/dynamic.txt"
# Remove only generated libraries, never original source or other builds.
find "$ROOT/service/lib" -maxdepth 1 -type f -name 'lib*-wnk.so.*' -delete
for f in "$BUILD"/runtime/*; do install -m 644 "$f" "$ROOT/service/lib/"; done
install -m 755 "$BUILD/starfish-probe" "$ROOT/service/starfish-probe"
cp "$ROOT"/LICENSE* "$ROOT/THIRD-PARTY-NOTICES.md" "$ROOT/libdovi-crates.txt" "$ROOT/service/licenses/"
cp "$ROOT/../phase3d-reference/third_party/curl/COPYING" "$ROOT/service/licenses/curl-COPYING.txt"
echo 'SUCCESS: ARM native service built.'
