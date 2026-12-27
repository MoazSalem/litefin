import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

/**
 * ============================================================================
 * Trailer Back Key Test Suite
 * ============================================================================
 * TrailerPlayer listens for keys in the capture phase and must consume every
 * Back key. One that gets through reaches the platform adapter, which navigates
 * the page behind the trailer while the trailer stays open.
 * The method is taken from the source and run on stubs.
 * ============================================================================
 */

const source = readFileSync(new URL('../src/components/TrailerPlayer.js', import.meta.url), 'utf8').replace(
    /\r\n/g,
    '\n'
);

function pressKey(keyCode, playerState) {
    const start = source.indexOf('\n    _handleKeyDown(e) {');
    assert.notStrictEqual(start, -1);
    const method = source.slice(start + 1, source.indexOf('\n    }\n', start) + 6);
    const calls = [];
    const player = Object.assign(vm.runInNewContext(`({${method}})`, { focusManager: { focusElement() {} } }), {
        _isLoading: false,
        _isQueueModalOpen: false,
        _isOsdVisible: false,
        _resetAutoHide() {},
        _showOsd() {},
        _hideOsd: () => calls.push('hideOsd'),
        _closeQueueModal: () => calls.push('closeQueueModal'),
        _close: () => calls.push('close'),
        ...playerState
    });
    player._handleKeyDown({
        keyCode,
        preventDefault: () => calls.push('preventDefault'),
        stopPropagation: () => calls.push('stopPropagation')
    });
    return calls;
}

// Backspace, Escape, desktop remote (BrowserBack), webOS, Tizen
for (const keyCode of [8, 27, 166, 461, 10009]) {
    test(`TrailerPlayer: Back key ${keyCode} is consumed in every state`, () => {
        const consumed = ['preventDefault', 'stopPropagation'];
        assert.deepEqual(pressKey(keyCode, { _isLoading: true }), [...consumed, 'close']);
        assert.deepEqual(pressKey(keyCode, {}), [...consumed, 'close']);
        assert.deepEqual(pressKey(keyCode, { _isOsdVisible: true }), [...consumed, 'hideOsd']);
        assert.deepEqual(pressKey(keyCode, { _isQueueModalOpen: true }), [...consumed, 'closeQueueModal']);
    });
}
