import { rowEntry } from '../../src/pages/shared/VirtualRowFocus.js';
import { mediaRowSizing } from '../../src/pages/shared/MediaRowSizing.js';
import { cardRoute } from '../../src/pages/shared/CardRoute.js';
import { watchItemChanges, hasMetadataChanges, prepareCardUpdates } from '../../src/pages/browse/shared/ItemChanges.js';
import { readLibrarySource } from './readLibrarySource.js';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { composePage } from '../../src/pages/shared/ComposePage.js';
import { rowTrack } from '../../src/pages/browse/shared/BrowseRow.js';

const pageSource = readLibrarySource('LibraryPage');
const modules = [...pageSource.matchAll(/from '\.\/([\w/]+)\.js'/g)].map((match) => match[1]);
const source = readLibrarySource('LibraryConfig', ...modules, 'LibraryPage')
    .replace(/^import [^;]+;/gm, '')
    .replace(/^export default LibraryPage;/m, 'LibraryPage;')
    .replace(/^export /gm, '');

// Exercise the page methods with deterministic TV services and DOM elements.
export function setupLibrary(id = 'movies', extra = {}) {
    const events = [];
    const prefs = new Map();
    const sections = new Map();
    const nodes = new Map();
    const rows = [];
    const element = () => ({
        dataset: {},
        style: {},
        classList: { add() {}, remove() {}, contains: () => false },
        appendChild: (node) => rows.push(node),
        querySelector: () => ({}),
        addEventListener(name, fn) {
            this[name] = fn;
        }
    });
    const Library = vm.runInNewContext(source, {
        Page: class {
            $(selector) {
                if (!nodes.has(selector)) nodes.set(selector, element());
                return nodes.get(selector);
            }
            setLoading(flag) {
                events.push(flag);
            }
            registerFocusSection(key, node, config) {
                sections.set(key, config);
            }
            reobserveImages() {
                events.push('base-images');
            }
            destroy() {
                events.push('base-destroy');
                this.onDestroyed();
            }
            onDestroyed() {
                events.push('base-cleanup');
            }
        },
        composePage,
        watchItemChanges,
        hasMetadataChanges,
        prepareCardUpdates,
        cardRoute,
        mediaRowSizing,
        rowEntry,
        rowTrack,
        URLSearchParams,
        document: { createElement: element, documentElement: { getAttribute: () => '' }, contains: () => true },
        storage: { getItem: (key) => prefs.get(key) ?? null },
        state: new Map(),
        platformInfo: {},
        logger: {
            create: () => ({
                info() {},
                warn() {},
                debug() {},
                error(message, error) {
                    throw error || Error(message);
                }
            })
        },
        focusManager: { getFocused: () => ({}), focusElement: (node) => events.push(node), invalidateCache() {} },
        layoutManager: { getAlphaPickerPosition: () => 'left' },
        CardRenderer: { createSkeletonHtml: () => '', createCardHtml: (item) => '<i>' + item.Id + '</i>' },
        lazyLoader: { observe() {} },
        VirtualCardRow: class {
            constructor(track, items, options) {
                this.items = items;
                this.options = options;
                this.currentIndex = 1;
                this.domNodes = new Map([[1, 'remembered']]);
            }
            handleMove(...args) {
                events.push(args);
                return 'next';
            }
            syncIndexFromNode(node) {
                events.push(node);
            }
            _updateWindow(index) {
                events.push(index);
            }
            focusByIndex(index) {
                return this.items[index];
            }
        },
        requestAnimationFrame: (cb) => cb(),
        i18n: { t: (key) => key },
        router: { navigate: (path) => events.push(path) },
        ...extra
    });
    const page = new Library();
    page.params = { id };
    Object.assign(page.state, { libraryId: id, libraryInfo: { CollectionType: id } });
    return { page, events, prefs, sections, rows };
}
