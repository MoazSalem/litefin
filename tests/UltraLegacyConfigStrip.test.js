import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The helper lives in scripts/ (not gulpfile.mjs) so importing it here does
// not pull in Gulp's task registry or its CWD-relative manifest reads.
const { stripServiceFromConfig } = await import('../scripts/strip-service-config.mjs');

// Fixture mirrors the structure of the shipped config.xml (widget shell,
// application with required_version, preview metadata/privilege, background
// service block, eden_resume app-control, and tizen:setting).
const FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="http://jellyfin.org/jellyfin" version="2.12.0" viewmodes="maximized">
   <tizen:application id="LitefinApp.Litefin" package="LitefinApp" required_version="2.3"></tizen:application>
   <tizen:privilege name="http://tizen.org/privilege/internet"/>
   <tizen:metadata key="http://samsung.com/tv/metadata/use.preview" value="bg_service"/>
   <tizen:privilege name="http://developer.samsung.com/privilege/preview"/>
   <tizen:app-control>
      <tizen:src name="index.html" reload="disable"/>
      <tizen:operation name="http://samsung.com/appcontrol/operation/eden_resume"/>
   </tizen:app-control>
   <tizen:setting screen-orientation="landscape"></tizen:setting>
   <tizen:service id="LitefinApp.ytresolver" type="service">
      <tizen:content src="services/service.js"></tizen:content>
      <tizen:name>ytresolver</tizen:name>
   </tizen:service>
</widget>
`;

function runStrip(extraArgs, fixture = FIXTURE) {
    const dir = mkdtempSync(path.join(tmpdir(), 'litefin-strip-'));
    try {
        writeFileSync(path.join(dir, 'config.xml'), fixture, 'utf8');
        stripServiceFromConfig(dir, ...extraArgs);
        return readFileSync(path.join(dir, 'config.xml'), 'utf8');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('stripServiceFromConfig is exported for behavioral testing', () => {
    assert.equal(typeof stripServiceFromConfig, 'function');
});

test('eden-only mode removes eden_resume but keeps service, setting and required_version', () => {
    const out = runStrip([false, null, true]);
    assert.ok(!out.includes('eden_resume'), 'eden_resume operation must be removed');
    assert.ok(!out.includes('<tizen:app-control>'), 'now-empty app-control block must be removed');
    assert.ok(out.includes('<tizen:service'), 'background service registration must be kept');
    assert.ok(out.includes('use.preview'), 'preview metadata must be kept in eden-only mode');
    assert.ok(out.includes('<tizen:setting'), 'tizen:setting must be kept in eden-only mode');
    assert.ok(out.includes('required_version="2.3"'), 'required_version must be kept');
});

test('eden-only block is removed even when a later app-control block has operations', () => {
    const fixture = FIXTURE.replace(
        '</widget>',
        `   <tizen:app-control>
      <tizen:operation name="http://samsung.com/appcontrol/operation/main"/>
   </tizen:app-control>
</widget>`
    );
    const out = runStrip([false, null, true], fixture);
    assert.ok(!out.includes('eden_resume'), 'eden_resume operation must be removed');
    assert.ok(out.includes('operation/main'), 'unrelated operation in later block must be kept');
    assert.equal((out.match(/<tizen:app-control>/g) || []).length, 1, 'empty eden block removed, later block kept');
});

test('paired (non-self-closing) eden_resume operation tag is removed', () => {
    const fixture = FIXTURE.replace(
        '<tizen:operation name="http://samsung.com/appcontrol/operation/eden_resume"/>',
        '<tizen:operation name="http://samsung.com/appcontrol/operation/eden_resume"></tizen:operation>'
    );
    const out = runStrip([false, null, true], fixture);
    assert.ok(!out.includes('eden_resume'), 'paired eden_resume operation must be removed');
    assert.ok(!out.includes('<tizen:app-control>'), 'now-empty app-control block must be removed');
});

test('same-block unrelated operation survives eden removal', () => {
    const fixture = FIXTURE.replace(
        '</tizen:app-control>',
        `       <tizen:operation name="http://samsung.com/appcontrol/operation/main"/>
   </tizen:app-control>`
    );
    const out = runStrip([false, null, true], fixture);
    assert.ok(!out.includes('eden_resume'), 'eden_resume operation must be removed');
    assert.ok(out.includes('<tizen:app-control>'), 'block with remaining operation must be kept');
    assert.ok(out.includes('operation/main'), 'unrelated operation must be kept');
});

test('full strip mode still removes service, preview and eden_resume (NoService regression)', () => {
    const out = runStrip([true, 'LitefinApp.litefin']);
    assert.ok(!out.includes('eden_resume'), 'eden_resume operation must be removed');
    assert.ok(!out.includes('<tizen:service'), 'background service registration must be removed');
    assert.ok(!out.includes('use.preview'), 'preview metadata must be removed');
    assert.ok(!out.includes('<tizen:setting'), 'tizen:setting must be removed when stripSetting is true');
    assert.ok(out.includes('id="LitefinApp.litefin"'), 'application id must be rewritten');
    assert.ok(out.includes('required_version="2.3"'), 'required_version must be kept');
});
