import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

/**
 * ============================================================================
 * Poster Highlight Settings Test Suite
 * ============================================================================
 * Highlight Color and Highlight Thickness (Settings > Display): the defaults
 * leave <html> untouched, so the theme's own border stays as it was, and every
 * option offered has a style and is accepted by the LayoutManager.
 * ============================================================================
 */

const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const source = read('ui/LayoutManager.js');
const css = read('styles/base.css');
const tab = read('pages/settings/tabs/DisplayTab.js');

function extractMethod(signature) {
    const start = source.indexOf(`\n    ${signature}`);
    assert.ok(start !== -1, `method not found: ${signature}`);
    return source.slice(start + 1, source.indexOf('\n    }\n', start) + 6);
}

const constants = source.match(/const HIGHLIGHT_\w+ = \[[^\]]+\];/g).join('\n');

function createManager() {
    const attributes = {};
    const stored = {};
    const context = vm.createContext({
        document: {
            documentElement: {
                setAttribute: (name, value) => (attributes[name] = value),
                removeAttribute: (name) => delete attributes[name]
            }
        },
        storage: { setItem: (key, value) => (stored[key] = value) },
        eventBus: { emit() {} },
        log: { info() {}, warn() {} }
    });
    const methods = ['setHighlightColor(color, save = true) {', 'setHighlightThickness(thickness, save = true) {'];
    const manager = vm.runInContext(`${constants}\n({\n${methods.map(extractMethod).join(',\n')}\n})`, context);
    return { manager, attributes, stored };
}

/** Option values of one dropdown in the Display tab. */
function options(id) {
    const start = tab.indexOf(`'${id}',`);
    assert.ok(start !== -1, `dropdown not found: ${id}`);
    return [...tab.slice(start, tab.indexOf(']', start)).matchAll(/value: '([^']+)'/g)].map((m) => m[1]);
}

test('the defaults leave <html> without attributes, also after another choice', () => {
    const { manager, attributes, stored } = createManager();
    manager.setHighlightColor('yellow');
    manager.setHighlightThickness('thick');
    assert.deepEqual(attributes, { 'data-highlight-color': 'yellow', 'data-highlight-thickness': 'thick' });
    assert.deepEqual(stored, { 'litefin:highlightColor': 'yellow', 'litefin:highlightThickness': 'thick' });

    manager.setHighlightColor('follow-theme');
    manager.setHighlightThickness('normal');
    assert.deepEqual(attributes, {});
});

test('unknown values are ignored', () => {
    const { manager, attributes, stored } = createManager();
    manager.setHighlightColor('url(x)');
    manager.setHighlightThickness('huge');
    assert.deepEqual([attributes, stored], [{}, {}]);
});

test('every option in the settings is accepted and has a style', () => {
    const colors = options('highlight-color-select');
    const thicknesses = options('highlight-thickness-select');
    assert.ok(colors.length > 2 && thicknesses.length > 2);

    for (const color of colors) {
        const { manager, stored } = createManager();
        manager.setHighlightColor(color);
        assert.equal(stored['litefin:highlightColor'], color);
        if (color !== 'follow-theme') assert.ok(css.includes(`html[data-highlight-color="${color}"] {`), color);
    }
    for (const thickness of thicknesses) {
        const { manager, stored } = createManager();
        manager.setHighlightThickness(thickness);
        assert.equal(stored['litefin:highlightThickness'], thickness);
    }
    assert.ok(css.includes('html[data-highlight-thickness="extra-thick"]'));
});

test('no highlight rule applies at the defaults', () => {
    const selectors = css.match(/^[^\n{}]*(?:data-highlight|--jf-focus-border-color: #)[^\n]*/gm);
    for (const line of selectors) assert.match(line, /^html\[data-highlight-(color|thickness)/);
});
