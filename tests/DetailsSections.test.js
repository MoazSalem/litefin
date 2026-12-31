import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { bindPersonSwitcher } from '../src/pages/details/person/PersonSwitcher.js';
import { composePage } from '../src/pages/details/shared/ComposePage.js';

// Supply the platform services at the module boundary without booting the TV app.
function loadSection(path, services) {
    const source = readFileSync(new URL('../src/pages/details/' + path + '.js', import.meta.url), 'utf8');
    const context = vm.createContext(services);
    vm.runInContext(source.replace(/^import .*;/gm, '').replace(/^export /gm, ''), context);
    return context;
}

test('page sections share the page receiver without sharing state or overwriting lifecycle methods', () => {
    class Page {
        destroy() {}
    }
    composePage(Page, {
        select(value) {
            this.value = value;
        }
    });
    const first = new Page();
    first.select(4);
    assert.equal(first.value, 4);
    assert.equal(new Page().value, undefined);
    assert.deepEqual(Object.keys(Page.prototype), []);
    assert.throws(() => composePage(Page, { destroy() {} }), /Duplicate page method/);
});

test('person filters handle clicks, remote Enter and Jellyfin keyboard Enter exactly once', () => {
    for (const acceptEnterKey of [true, false]) {
        const buttons = ['all', 'movie', 'tv'].map((filter) => ({
            dataset: { filter },
            classList: {
                toggle(name, active) {
                    this.active = active;
                }
            }
        }));
        const page = { _selectedFilter: 'all', $: () => ({ querySelectorAll: () => buttons }) };
        const renders = [];
        bindPersonSwitcher(page, () => renders.push(page._selectedFilter), acceptEnterKey);
        const event = { preventDefault() {}, stopPropagation() {} };
        buttons[1].onkeydown({ ...event, key: 'Enter' });
        assert.equal(renders.length, acceptEnterKey ? 1 : 0);
        buttons[1].onclick(event);
        buttons[2].onkeydown({ ...event, keyCode: 13 });
        buttons[2].onclick(event);
        assert.deepEqual(renders, ['movie', 'tv']);
        assert.deepEqual(
            buttons.map((b) => b.classList.active),
            [false, false, true]
        );
    }
});

test('overview uses the two-pixel overflow tolerance and only forces nonempty text', () => {
    for (const always of [true, false]) {
        const { updateOverviewButton } = loadSection('shared/DetailsOverview', {
            shouldAlwaysShowOverviewButton: () => always,
            getOverviewButtonText: () => (always ? 'Details' : 'More')
        });
        const button = {
            setAttribute(key, value) {
                this[key] = value;
            }
        };
        const show = (textContent, scrollHeight) =>
            updateOverviewButton({ textContent, scrollHeight, clientHeight: 50 }, button);
        assert.equal(show('  ', 50), false);
        assert.equal(show('short', 52), always);
        assert.equal(show('long', 53), true);
        assert.equal(button['data-i18n'], always ? 'DetailedView' : 'ShowMore');
        assert.equal(button.textContent, always ? 'Details' : 'More');
    }
});

test('biography preserves provider text handling and wires both directions of remote navigation', () => {
    for (const html of [false, true]) {
        const target = html ? 'person-fav-actions' : 'person-tab-switcher';
        const config = { container: {} };
        const bio = { querySelectorAll: () => [] };
        const button = { style: {}, setAttribute() {} };
        const nodes = { '#person-bio': bio, '.see-more-btn': button };
        let focus,
            frame,
            clicks = 0;
        const page = {
            $: (selector) => nodes[selector],
            registerFocusSection: (name, el, options) => {
                focus = options;
            },
            _checkOverviewTruncation: () => updateBiographyFocus(page, target, () => clicks++)
        };
        const { showBiography, updateBiographyFocus } = loadSection('person/PersonBiography', {
            getOverviewClampClass: () => 'clamp',
            getOverviewButtonText: () => 'More',
            shouldAlwaysShowOverviewButton: () => false,
            updateOverviewButton: () => true,
            requestAnimationFrame: (cb) => {
                frame = cb;
            },
            focusManager: { getSectionConfig: () => config, register: (id) => assert.equal(id, target) }
        });
        showBiography(page, '<b>Biography</b>', { html });
        assert.equal(bio[html ? 'innerHTML' : 'textContent'], '<b>Biography</b>');
        assert.equal(button.style.display, 'none');
        frame();
        assert.equal(button.style.display, 'block');
        assert.equal(focus.leaveDown, target);
        assert.equal(config.leaveUp, 'person-see-more');
        button.onclick();
        assert.equal(clicks, 1);
    }
});
