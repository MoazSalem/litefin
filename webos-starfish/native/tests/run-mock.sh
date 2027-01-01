#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cc -std=c11 -Wall -Wextra -Werror -Isrc tests/test-video-bitrate.c -o "$T/test-video-bitrate"
"$T/test-video-bitrate"
cc -Wall -Wextra -Werror -shared -fPIC tests/mock.c -o "$T/libplayerAPIs.so.1"
cc -std=c11 -Wall -Wextra -Werror -Isrc tests/test.c tests/mock_source.c src/feed_probe.c src/packet_buffer.c src/subtitle_snapshot.c -ldl -pthread -o "$T/test"
LD_LIBRARY_PATH="$T" "$T/test"
MOCK_REFUSE=1 LD_LIBRARY_PATH="$T" "$T/test"
MOCK_OPEN_FAIL=1 LD_LIBRARY_PATH="$T" "$T/test"

MOCK_SEEK=1 LD_LIBRARY_PATH="$T" "$T/test"

MOCK_SEEK=1 MOCK_ABSOLUTE=1 LD_LIBRARY_PATH="$T" "$T/test"

MOCK_SEEK=1 MOCK_NATIVE_REFUSE=1 LD_LIBRARY_PATH="$T" "$T/test"
cc -std=c11 -Wall -Wextra -Werror -Isrc tests/test-subtitles.c src/subtitle_snapshot.c -pthread -o "$T/test-subtitles"
"$T/test-subtitles"

MOCK_SEEK=1 MOCK_AUDIO=1 LD_LIBRARY_PATH="$T" "$T/test"
cc -std=c11 -Wall -Wextra -Werror -Isrc tests/test-buffer.c src/packet_buffer.c -pthread -o "$T/test-buffer"
"$T/test-buffer"
MOCK_FULL=1 LD_LIBRARY_PATH="$T" "$T/test"
MOCK_BITRATE=1 MOCK_FULL=1 LD_LIBRARY_PATH="$T" "$T/test"
MOCK_STALL=1 LD_LIBRARY_PATH="$T" "$T/test"
MOCK_DOLBY=1 LD_LIBRARY_PATH="$T" "$T/test"
