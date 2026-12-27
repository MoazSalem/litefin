#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cc -std=c11 -Wall -Wextra -Werror -Isrc tests/test-track-metadata.c -o "$T/test-track-metadata"
"$T/test-track-metadata"
