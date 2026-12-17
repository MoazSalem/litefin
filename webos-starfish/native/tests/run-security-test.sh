#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cc -std=c11 -Wall -Wextra -Werror -Isrc tests/test-security.c -o "$T/test-security"
"$T/test-security"
python3 tests/check-security-wiring.py
