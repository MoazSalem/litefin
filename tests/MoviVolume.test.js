import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Load the backend methods without the desktop bundle's CSS imports.
const source = readFileSync(new URL('../src/player/core/MoviVideoPlayer.js', import.meta.url), 'utf8');
const methods = source.slice(source.indexOf('    _syncOutputVolume() {'), source.indexOf('    setSpeed(speed) {'));
const Backend = new Function('MediaHelper', 'return class Backend {' + methods + '}')({ saveVolume() {} });

test('slider repairs a scheduled gain overriding the requested volume', () => {
    const backend = new Backend();
    const renderer = {
        gainNode: { gain: { value: 1 } },
        perceptualGain: value => value ** 2,
        rampGain(target) { this.gainNode.gain.value = target; }
    };
    const player = { audioRenderer: renderer, getVolume: () => backend._moviElement.volume };
    backend._moviElement = { player };
    backend.setVolume(50);
    assert.equal(renderer.gainNode.gain.value, 0.25);
    backend.setVolume(0);
    assert.equal(renderer.gainNode.gain.value, 0);
    renderer._fadingOut = true;
    backend.setVolume(100);
    assert.equal(renderer.gainNode.gain.value, 0);
});

test('volume survives delayed output creation and mute', () => {
    const backend = new Backend();
    const element = backend._moviElement = {};
    backend.setVolume(35);
    let output = 1;
    element.player = { getVolume: () => output, setVolume: value => { output = value; } };
    element.muted = true;
    backend._syncOutputVolume();
    assert.equal(output, 1);
    element.muted = false;
    backend._syncOutputVolume();
    assert.equal(output, 0.35);
});
