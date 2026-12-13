import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/player-osd.css', import.meta.url), 'utf8');

function declarations(selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = css.match(new RegExp('^' + escaped + '\\s*\\{([^}]*)\\}', 'm'));
    assert.ok(match, `Missing rule: ${selector}`);
    return match[1];
}

test('webOS: Playback Info overlay has no opacity transition', () => {
    const rule = declarations('html[data-platform="webos"] #osdPlaybackInfoOverlay');
    assert.match(rule, /(?:^|\s)transition:\s*none\s*;/);
});

test('webOS: hidden Playback Info removes its backdrop surface immediately', () => {
    const rule = declarations('html[data-platform="webos"] #osdPlaybackInfoOverlay:not(.visible)');
    assert.match(rule, /(?:^|\s)display:\s*none\s*;/);
    assert.match(rule, /(?:^|\s)visibility:\s*hidden\s*;/);
    assert.match(rule, /(?:^|\s)-webkit-backdrop-filter:\s*none\s*;/);
    assert.match(rule, /(?:^|\s)backdrop-filter:\s*none\s*;/);
});

test('Playback Info retains its visible appearance and default fade on other platforms', () => {
    const base = declarations('#osdPlaybackInfoOverlay');
    const visible = declarations('#osdPlaybackInfoOverlay.visible');
    assert.match(base, /(?:^|\s)display:\s*flex\s*;/);
    assert.match(base, /(?:^|\s)transition:\s*opacity\s+/);
    assert.match(base, /(?:^|\s)backdrop-filter:\s*blur\(20px\)\s*;/);
    assert.match(visible, /(?:^|\s)opacity:\s*1\s*;/);
    assert.match(visible, /(?:^|\s)pointer-events:\s*all\s*;/);
});
