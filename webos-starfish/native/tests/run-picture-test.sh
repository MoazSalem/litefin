#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
for name in video-rect hevc-sei; do
    cc -std=c11 -Wall -Wextra -Werror -g -fsanitize=address,undefined -fno-sanitize-recover=all -Isrc "tests/test-$name.c" -o "$T/test-$name"
    "$T/test-$name"
done
