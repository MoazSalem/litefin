#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
R=../phase3d-reference
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
FLAGS=(-std=c++17 -include algorithm -O2 -Wall -Wextra -pthread -I"$R/net/include" -I"$R/async/include" -I"$R/logging/include" -isystem "$R/third_party/curl/include" -I"$R/tests/unit" -Isrc)
BASE=("$R/net/src/http.cpp" "$R/net/src/http_stream.cpp" "$R/async/src/async.cpp" "$R/logging/src/log.cpp")
c++ "${FLAGS[@]}" "$R/tests/unit/test_http_stream.cpp" "${BASE[@]}" -o "$T/http-stream"
"$T/http-stream"
c++ "${FLAGS[@]}" tests/test-http-bridge.cpp src/http_reader_bridge.cpp "${BASE[@]}" "$R/net/src/curl_transport.cpp" "$R/net/src/curl_api.cpp" -ldl -o "$T/http-bridge"
python3 "$R/tests/integration/http_server.py" "$T/http-bridge"
python3 tests/run-http-security-test.py "$T/http-bridge"
