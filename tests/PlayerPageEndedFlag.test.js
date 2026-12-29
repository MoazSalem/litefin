import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

/**
 * ============================================================================
 * PlayerPage Duplicate Ended Flag Test Suite
 * ============================================================================
 * Android ExoPlayer can emit a late duplicate 'ended' event while the page is
 * already switching to the next queue item (or exiting). That ignored event
 * must not leave _isPlaybackEnded set, otherwise the next stop report carries
 * full duration and marks the newly started episode as watched immediately.
 * ============================================================================
 */

const source = readFileSync(new URL('../src/pages/PlayerPage.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** Source of one class method, from its signature to the closing brace at method indentation. */
function extractMethod(signature) {
    const start = source.indexOf(`\n    ${signature}`);
    assert.ok(start !== -1, `method not found: ${signature}`);
    const end = source.indexOf('\n    }\n', start);
    return source.slice(start + 1, end + 6);
}

const quietLog = { info() {}, debug() {}, warn() {}, error() {} };

function createPage({ hasNext = false, pendingNeighbours } = {}) {
    const methods = vm.runInContext(
        `({\n${extractMethod('async _onEnded() {')}\n})`,
        vm.createContext({
            log: quietLog,
            PlayerSettings: { get: () => true },
            eventBus: { emit() {} },
            playQueue: {
                getRepeatMode: () => 'RepeatNone',
                getCurrentItem: () => page._item,
                pendingNeighbours,
                hasNext: typeof hasNext === 'function' ? hasNext : () => hasNext
            }
        })
    );
    const page = Object.create(methods);
    Object.assign(page, {
        _item: { Id: 'A', Type: 'Movie' },
        _isExiting: false,
        _isSwitching: false,
        _isPlaybackEnded: false,
        stopExitCalls: [],
        _stopAndExit(...args) {
            this.stopExitCalls.push(args);
        }
    });
    return page;
}

test('PlayerPage: a duplicate ended during a switch does not mark the next item as ended', () => {
    const page = createPage({ hasNext: true });
    page._isSwitching = true;

    page._onEnded();

    assert.strictEqual(page._isPlaybackEnded, false, 'stale ended event leaked into the next item');
});

test('PlayerPage: a duplicate ended while exiting does not mark playback as completed', () => {
    const page = createPage();

    page._isExiting = true;
    page._onEnded();

    assert.strictEqual(page._isPlaybackEnded, false, 'late ended event overrode the user stop position');
});

test('PlayerPage: a real natural end still marks playback as ended', () => {
    const page = createPage({ hasNext: false });

    page._onEnded();

    assert.strictEqual(page._isPlaybackEnded, true);
    assert.strictEqual(page.stopExitCalls.length, 1);
});

test('PlayerPage: an episode ending before adjacency resolves waits for its successor', async () => {
    let ready = false;
    const pendingNeighbours = Promise.resolve().then(() => { ready = true; });
    const page = createPage({ hasNext: () => ready, pendingNeighbours });
    page._item.Type = 'Episode';
    let advances = 0;
    page._playNextItem = () => advances++;
    const ended = page._onEnded();
    assert.equal(advances, 0);
    await ended;
    assert.equal(advances, 1);
    assert.equal(page.stopExitCalls.length, 0);
});
