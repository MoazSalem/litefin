#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Structural checks complement (not replace) runtime and device tests."""
import json
from pathlib import Path
import re
root = Path(__file__).resolve().parents[1]
src = (root / 'src/probe.c').read_text()
svc = json.loads((root / 'service/services.json').read_text())
expected = {v['name'] for service in svc['services'] for v in service['commands']}
table = src.split('static LSMethod methods[]=')[1].split(';', 1)[0]
callbacks = dict(re.findall(r'\{"([^"]+)",guarded_([a-z_]+),0\}', table))
assert set(callbacks) == expected and len(expected) == 9
assert all('GUARDED('+handler+')' in src for handler in callbacks.values())
assert 'starfish_caller_allowed(LSMessageGetApplicationID(m), LSMessageGetSenderServiceName(m))' in src
assert src.index('return reject_caller(h,m)') < src.index('return callback(h,m,data)')
assert 'container_select(url,audio,auth)' in src
assert 'container_select(local,audio,NULL)' in src
container = (root / 'src/container_source.c').read_text()
assert 'if(network!=1)' in container and 'input_name="stream"' in container
assert 'selected_local?"file":"none"' in container
assert container.index('if(network!=1)') < container.index('avformat_open_input(&s->fmt,input_name')
print('OK: all 9 LS2 methods guarded; network transport fails closed; USB path uses no token')
