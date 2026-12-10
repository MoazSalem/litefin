import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * ============================================================================
 * Sidebar Libraries Popover Label Position Test Suite
 * ============================================================================
 * In the collapsed layouts (modern-collapsed, floating-buttons,
 * floating-island) a focused rail item shows its name as a tooltip, moved
 * into place with translate3d(0, -50%, 0). The Libraries popover's buttons
 * are .sidebar-item too, so that reveal rule also matched them, and its
 * #main-sidebar selectors out-ranked the popover's own reset: the focused
 * library's name sat half its height too high inside its highlight.
 *
 * The popover rule that keeps the names in place must set transform: none
 * and out-rank every reveal selector that can match a popover label.
 * ============================================================================
 */

const css = readFileSync(new URL('../src/styles/modern/sidebar.css', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');

const LAYOUTS = ['modern-collapsed', 'floating-buttons', 'floating-island'];

/** All rules as { selectors, body }. The file has no nested at-rules around these blocks. */
function rules() {
    const out = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(css))) {
        out.push({
            selectors: m[1]
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            body: m[2]
        });
    }
    return out;
}

/** CSS specificity [ids, classes/attributes/pseudo-classes, elements]; :not() counts its argument. */
function specificity(selector) {
    let s = selector.replace(/:not\(([^()]*)\)/g, ' $1 ');
    const ids = (s.match(/#[\w-]+/g) || []).length;
    s = s.replace(/#[\w-]+/g, ' ');
    const attrs = (s.match(/\[[^\]]*\]/g) || []).length;
    s = s.replace(/\[[^\]]*\]/g, ' ');
    const classes = (s.match(/\.[\w-]+/g) || []).length + (s.match(/:(?!:)[\w-]+/g) || []).length;
    s = s.replace(/\.[\w-]+/g, ' ').replace(/::?[\w-]+/g, ' ');
    const elements = (s.match(/(^|[\s>+~])[a-z][\w-]*/gi) || []).length;
    return [ids, attrs + classes, elements];
}

const outranks = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]);

test('Sidebar popover: a rule keeps every popover name in place (transform: none) in all collapsed layouts', () => {
    const keep = rules().filter((r) => /(^|;)\s*transform:\s*none\s*!important/.test(r.body));
    for (const layout of LAYOUTS) {
        const found = keep.some((r) =>
            r.selectors.some(
                (sel) =>
                    sel.includes(`[data-layout-sidebar="${layout}"]`) &&
                    sel.includes('#main-sidebar') &&
                    sel.includes('#sidebar-sub-libraries') &&
                    sel.endsWith('.library-item .item-text')
            )
        );
        assert.ok(found, `no transform: none rule for popover names under #main-sidebar in ${layout}`);
    }
});

test('Sidebar popover: the keep-in-place rule out-ranks every tooltip reveal selector that matches a popover name', () => {
    const all = rules();
    const reveal = all
        .filter((r) => /transform:\s*translate3d\(0,\s*-50%,\s*0\)\s*scale\(1\)\s*!important/.test(r.body))
        .flatMap((r) => r.selectors)
        // Selectors that can match a popover label: a .sidebar-item state selector ending in .item-text,
        // not excluding the popover
        .filter((sel) => /\.sidebar-item(:focus|\.focused|:hover) \.item-text$/.test(sel))
        .filter((sel) => !sel.includes(':not(#sidebar-sub-libraries *)'));
    assert.ok(reveal.length > 0, 'expected the tooltip reveal rule in modern/sidebar.css');

    const keep = all
        .filter((r) => /(^|;)\s*transform:\s*none\s*!important/.test(r.body))
        .flatMap((r) => r.selectors)
        .filter((sel) => sel.includes('#sidebar-sub-libraries') && sel.endsWith('.library-item .item-text'));

    for (const sel of reveal) {
        const layout = (sel.match(/\[data-layout-sidebar="([\w-]+)"\]/) || [])[1];
        const rivals = keep.filter((k) => !layout || k.includes(`[data-layout-sidebar="${layout}"]`));
        const best = rivals.map(specificity).reduce((a, b) => (outranks(b, a) ? b : a), [0, 0, 0]);
        assert.ok(
            outranks(best, specificity(sel)),
            `"${sel}" (${specificity(sel)}) still lifts popover names: best keep-in-place rule is (${best})`
        );
    }
});
