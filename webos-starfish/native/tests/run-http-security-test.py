#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Loopback-only integration test using the real native libcurl bridge."""
import http.server
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import threading

sys.dont_write_bytecode = True
ref = Path(__file__).resolve().parents[2] / 'phase3d-reference/tests/integration/http_server.py'
spec = importlib.util.spec_from_file_location('fixture_server', ref)
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
requests = []

class Handler(fixture.Handler):
    def do_GET(self):
        self.handle_test()

    def do_HEAD(self):
        self.handle_test()

    def handle_test(self):
        auth = self.headers.get('Authorization')
        assert self.headers.get('X-Emby-Token') is None
        assert self.headers.get('Host') == f'localhost:{self.server.server_port}'
        token = auth[len('MediaBrowser Token="'):-1] if auth and auth.startswith('MediaBrowser Token="') and auth.endswith('"') else None
        requests.append((self.path, token, self.headers.get('Range')))
        if self.path == '/target':
            return self._send(200, b'redirect must not be followed')
        if token != 'fixture-token+1':
            return self._send(401, b'')
        if self.path == '/redirect':
            return self._send(302, b'', {'Location': '/target'})
        assert self.path == '/secure-range', self.path
        self._ranged(24000000, lambda offset, count: bytes((offset + i) % 251 for i in range(count)),
                     drop=4194304)

with http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    env = dict(os.environ, WNK_TEST_HTTP_BASE=f'http://localhost:{server.server_port}', STARFISH_TEST_HEADERS='1')
    try:
        subprocess.run([sys.argv[1]], env=env, check=True, timeout=90)
    finally:
        server.shutdown()
        thread.join()
assert not any(path == '/target' for path, _, _ in requests), 'Redirect was followed'
assert all('?' not in path for path, _, _ in requests), 'URL contained query parameters'
good = [(path, byte_range) for path, token, byte_range in requests if token == 'fixture-token+1']
range_requests = [byte_range for path, byte_range in good if path == '/secure-range']
assert len(range_requests) >= 3 and all(r and r.startswith('bytes=') for r in range_requests), range_requests
assert ('/redirect', 'fixture-token+1', 'bytes=0-') in requests
assert len([1 for _, token, _ in requests if token == 'wrong-token']) == 1
assert all(token in ('fixture-token+1', 'wrong-token') for _, token, _ in requests)
print(f'OK: auth header on all {len(range_requests)} real Range requests; no URL token; redirect target never reached')
