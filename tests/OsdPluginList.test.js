import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

/**
 * ============================================================================
 * Plugin Lists and Buttons in the Player Controls
 * ============================================================================
 * D-pad moves into and out of a list added by a plugin, beside a prompt such as
 * Skip Intro, and plugin buttons that come and go without moving the focus.
 * ============================================================================
 */

const source = readFileSync(new URL('../src/player/osd/OSDController.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace('export default class OSDController', 'class OSDController');

const person = (id) => ({ id, closest: (s) => (s === '.plugin-widget-list' ? {} : null) });
const skip = { id: 'skip', closest: () => null };

function createOsd(overlays, { below = false, dir = 'ltr' } = {}) {
    const context = vm.createContext({
        Component: class {},
        document: { documentElement: { dir } },
        logger: { create: () => ({ info() {}, error() {}, warn() {}, debug() {} }) },
        PlayerSettings: { get: (key) => (key === 'osdButtonsLocation' && below ? 'below' : undefined) }
    });
    const OSD = vm.runInContext(source + '\nOSDController;', context);
    const osd = Object.create(OSD.prototype);
    Object.assign(osd, {
        _isOsdVisible: true,
        _cachedOverlayRow: overlays,
        _cachedHeaderRow: [{ id: 'back' }],
        _currentFocusRow: 1,
        _currentFocusIndex: 3,
        show() {},
        _clearMagicHover() {},
        _updateFocus() {},
        _findActionIndex: () => 3,
        _getControls: () => osd.controls
    });
    osd.at = () =>
        osd._currentFocusRow === -1
            ? overlays[osd._currentFocusIndex].id
            : ['header', 'controls', 'seekbar'][osd._currentFocusRow];
    osd.press = (...keys) => keys.map((key) => osd._navigate(key) && osd.at());
    return osd;
}

const people = ['a', 'b', 'c'].map(person);

test('Up enters the list at the bottom and leaves it at the top', () => {
    assert.deepEqual(createOsd(people).press('up', 'up', 'up', 'up'), ['c', 'b', 'a', 'header']);
    assert.deepEqual(createOsd(people).press('up', 'up', 'down', 'down'), ['c', 'b', 'c', 'controls']);
});

test('Up enters the list from the seekbar when the buttons are below it', () => {
    const osd = createOsd(people, { below: true });
    assert.deepEqual(osd.press('up', 'up', 'up', 'down', 'down'), ['seekbar', 'c', 'b', 'c', 'seekbar']);
});

test('the press that reveals the controls does not go on into the list', () => {
    const osd = createOsd(people);
    osd._isOsdVisible = false;
    osd.show = () => (osd._isOsdVisible = true);
    assert.deepEqual(osd.press('up', 'up'), ['controls', 'c']);
    assert.equal(osd._currentFocusIndex, 2);

    const withPrompt = createOsd([skip, ...people]);
    withPrompt._isOsdVisible = false;
    assert.deepEqual(withPrompt.press('up'), ['skip']);
});

test('a prompt comes first, with the list beside it', () => {
    const osd = createOsd([skip, ...people]);
    assert.deepEqual(osd.press('up', 'right', 'right', 'left', 'down'), ['skip', 'c', 'c', 'skip', 'controls']);
    assert.deepEqual(createOsd([skip, ...people], { dir: 'rtl' }).press('up', 'left', 'right'), ['skip', 'c', 'skip']);
});

test('Down from a prompt beside the list goes to the seekbar when the buttons are below it', () => {
    const osd = createOsd([skip, ...people], { below: true });
    osd._currentFocusRow = 2;
    assert.deepEqual(osd.press('up', 'down'), ['skip', 'seekbar']);
    assert.equal(osd._currentFocusIndex, 0);
});

test('a prompt that hides does not move the focus out of the list', () => {
    const osd = createOsd([skip, ...people]);
    osd._currentFocusRow = -1;
    osd._currentFocusIndex = 2;
    osd._cacheFocusableElements = () => (osd._cachedOverlayRow = people);
    osd.restoreControlsFocus();
    assert.equal(osd._currentFocusRow, -1);
    assert.equal(osd._cachedOverlayRow[osd._currentFocusIndex].id, 'b');
});

test('Left and Right stay in the list when there is nothing beside it', () => {
    assert.deepEqual(createOsd(people).press('up', 'left', 'right'), ['c', 'c', 'c']);
});

test('without a list nothing changes', () => {
    assert.deepEqual(createOsd([skip]).press('up', 'up'), ['skip', 'header']);
    assert.deepEqual(createOsd([]).press('up'), ['header']);
});

test('plugin buttons do not move the focus to another button', () => {
    const osd = createOsd([]);
    const [play, subtitles, settings] = ['play', 'subtitles', 'settings'].map((id) => ({ id }));
    osd.controls = [play, subtitles, settings];
    const parentNode = {
        insertBefore: (btn) => osd.controls.splice(2, 0, btn),
        removeChild: (btn) => osd.controls.splice(osd.controls.indexOf(btn), 1)
    };
    subtitles.parentNode = parentNode;
    osd._osdEl = { querySelector: () => subtitles };
    osd._config = {};
    osd._findActionIndex = () => 0;
    osd._currentFocusIndex = 2;

    const button = { id: 'x', parentNode };
    let pressed = 0;
    osd.addPluginButton(button, 'plugin:x', () => pressed++);
    assert.equal(osd.controls[osd._currentFocusIndex], settings);
    osd._executeActionDirect('plugin:x');
    assert.equal(pressed, 1);

    osd.removePluginButton(button, 'plugin:x');
    assert.equal(osd.controls[osd._currentFocusIndex], settings);
    osd._lastActionTime = 0;
    osd._executeActionDirect('plugin:x');
    assert.equal(pressed, 1);
});

test('a plugin button goes at the end of the controls when there is no subtitles button', () => {
    const osd = createOsd([]);
    const right = { children: [], appendChild: (btn) => right.children.push(btn) };
    osd._osdEl = { querySelector: (s) => (s === '.osd-controls-right' ? right : null) };
    osd._config = {};
    osd._findActionIndex = () => 0;
    osd.controls = [];
    const button = { id: 'x' };
    assert.equal(
        osd.addPluginButton(button, 'plugin:x', () => {}),
        true
    );
    assert.deepEqual(right.children, [button]);

    osd._osdEl = { querySelector: () => null };
    assert.equal(
        osd.addPluginButton({ id: 'y' }, 'plugin:y', () => {}),
        false
    );
});
