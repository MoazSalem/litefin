import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedRowNavigation, titledRow } from '../src/pages/browse/shared/BrowseRow.js';

test('Home row retains the title, track ID and whitespace of the mounted skeleton replacement', () => {
    assert.equal(
        titledRow('A &amp; B', 'row-items-resume'),
        `
            <h2 class="row-title">A &amp; B</h2>
            <div class="row-items" id="row-items-resume">
                <div class="row-items-track"></div>
            </div>
        `
    );
});

test('row movement uses the current DOM index and lets spatial navigation handle edges', () => {
    const next = {};
    const focused = [];
    const row = {
        handleMove(direction, index) {
            assert.equal(index, 3);
            return direction === 'right' ? next : null;
        }
    };
    const { onMove } = indexedRowNavigation(row, { focusElement: (node) => focused.push(node) });
    const current = { dataset: { virtualIndex: '3' } };
    assert.equal(onMove('right', null), false);
    assert.equal(onMove('right', { dataset: {} }), false);
    assert.equal(onMove('left', current), false);
    assert.equal(onMove('right', current), true);
    assert.deepEqual(focused, [next]);
});

test('vertical entry reuses the remembered card or remounts its window once after eviction', () => {
    const mounted = { isConnected: true };
    const replacement = {};
    const row = {
        currentIndex: 7,
        domNodes: new Map([[7, mounted]]),
        _updateWindow(index) {
            assert.equal(index, 7);
            this.domNodes.set(index, replacement);
        }
    };
    const { onEnter } = indexedRowNavigation(row);
    assert.equal(onEnter(null, { direction: 'up' }), null);
    assert.equal(onEnter({}, { direction: 'right' }), null);
    assert.equal(onEnter({}, { direction: 'up' }), mounted);
    mounted.isConnected = false;
    assert.equal(onEnter({}, { direction: 'down' }), replacement);
});
