/**
 * ============================================================================
 * Litefin - CssPruner (inactive style variants out of the rule set)
 * ============================================================================
 * Every look setting is an attribute on <html> (data-layout-sidebar,
 * data-layout-media-rows, data-theme-mode, data-layout-tier, ...) and every
 * variant of every setting stays loaded: about 4,000 selectors on Home, more
 * than half of them gated on an <html> attribute value that is not active.
 * The browser cannot reject such a rule by attribute *value* from its fast
 * ancestor filter, so on every restyle (each focus change) each element is
 * checked against all of them by walking up to <html>.
 *
 * This module takes those rules out of the CSSOM while their gate is false
 * and puts them back the moment an <html> attribute changes (MutationObserver
 * callbacks run before the next style recalculation), then prunes again for
 * the new values. Only rules whose selector starts with an `html[...]` /
 * `html:not([...])` compound are touched, and only when that compound can
 * be evaluated exactly, so computed styles are identical by construction.
 * ============================================================================
 */

import { logger } from './Logger.js';

const log = logger.create('CssPruner');

// Attributes whose changes never affect the gates handled here
const IGNORED_ATTRIBUTES = { style: 1, class: 1 };

// Leading `html` compound: attribute tests, :not([attr]) tests and classes (classes are
// not evaluated — a false attribute test alone already rules the compound out)
const HTML_GATE = /^html((?:\[[^\]]+\]|:not\(\[[^\]]+\]\)|\.[\w-]+)+)(?![\w(:-])/;
const ATTR = /\[\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*\]/;

/**
 * Split a selector list at top-level commas (not inside parentheses or quotes).
 * @param {string} text
 * @returns {string[]}
 */
function splitSelectors(text) {
    const out = [];
    let depth = 0;
    let quote = null;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
            quote = c;
        } else if (c === '(' || c === '[') {
            depth++;
        } else if (c === ')' || c === ']') {
            depth--;
        } else if (c === ',' && depth === 0) {
            out.push(text.slice(start, i).trim());
            start = i + 1;
        }
    }
    out.push(text.slice(start).trim());
    return out;
}

/**
 * Evaluate one attribute condition against <html>.
 * @returns {boolean|null} true/false, or null when it cannot be evaluated exactly
 */
function testAttr(root, cond) {
    const m = ATTR.exec(cond);
    if (!m) return null;
    const name = m[1];
    const op = m[2];
    const want = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5];
    const has = root.hasAttribute(name);
    if (!op) return has;
    if (!has) return false;
    const v = root.getAttribute(name);
    switch (op) {
        case '=':
            return v === want;
        case '^=':
            return want !== '' && v.indexOf(want) === 0;
        case '$=':
            return want !== '' && v.slice(-want.length) === want;
        case '*=':
            return want !== '' && v.indexOf(want) !== -1;
        case '~=':
            return v.split(/\s+/).indexOf(want) !== -1;
        case '|=':
            return v === want || v.indexOf(want + '-') === 0;
        default:
            return null;
    }
}

/**
 * Whether a single selector can match anything given the current <html> attributes.
 * Unknown forms count as live.
 * @param {HTMLElement} root
 * @param {string} selector
 * @returns {boolean}
 */
function isLive(root, selector) {
    const m = HTML_GATE.exec(selector);
    if (!m) return true;
    const gate = m[1];
    const parts = gate.match(/:not\(\[[^\]]+\]\)|\[[^\]]+\]/g) || [];
    for (const part of parts) {
        const negated = part.indexOf(':not(') === 0;
        const result = testAttr(root, negated ? part.slice(5, -1) : part);
        if (result === null) return true;
        if ((negated ? !result : result) === false) return false;
    }
    return true;
}

class CssPruner {
    constructor() {
        this._removed = []; // { parent, index, cssText } in deletion order
        this._rewritten = []; // { rule, selectorText }
        this._observer = null;
        this._headObserver = null;
        this._enabled = false;
        this._stats = { runs: 0, removed: 0, rewritten: 0, ms: 0 };
    }

    /**
     * Start pruning (once, after the boot stylesheet and the <html> attributes are in place).
     */
    start() {
        if (this._enabled || typeof document === 'undefined' || typeof MutationObserver !== 'function') return;
        this._enabled = true;
        const root = document.documentElement;
        // Diagnostics hook (perf lab / remote inspector)
        window.__cssPrunerStats = () => this.stats;
        window.__cssPruner = this;

        this._observer = new MutationObserver((records) => {
            for (let i = 0; i < records.length; i++) {
                if (!IGNORED_ATTRIBUTES[records[i].attributeName]) {
                    this.refresh();
                    return;
                }
            }
        });
        this._observer.observe(root, { attributes: true });

        // Page chunks add their stylesheets later: prune each once it is parsed
        this._headObserver = new MutationObserver((records) => {
            for (const rec of records) {
                for (let i = 0; i < rec.addedNodes.length; i++) this._watchSheet(rec.addedNodes[i]);
            }
        });
        this._headObserver.observe(document.head, { childList: true });
        // Stylesheets requested before start() (modern layer, theme) may still be loading
        const pending = document.querySelectorAll('link[rel~="stylesheet"]');
        for (let i = 0; i < pending.length; i++) this._watchSheet(pending[i], true);

        this.refresh();
    }

    /**
     * Prune a stylesheet element once its rules are available.
     * @param {Node} node
     * @param {boolean} [onlyIfPending=false] - Skip sheets that are already parsed (refresh() covers them)
     * @private
     */
    _watchSheet(node, onlyIfPending = false) {
        if (node.tagName === 'LINK' && /stylesheet/i.test(node.rel || '')) {
            let ready = false;
            try {
                ready = !!(node.sheet && node.sheet.cssRules);
            } catch (_) {
                ready = false;
            }
            if (ready) {
                if (!onlyIfPending) this._pruneSheet(node.sheet);
            } else {
                node.addEventListener('load', () => this._enabled && node.sheet && this._pruneSheet(node.sheet), {
                    once: true
                });
            }
        } else if (node.tagName === 'STYLE' && node.sheet && !onlyIfPending) {
            this._pruneSheet(node.sheet);
        }
    }

    /**
     * Stop pruning and put every rule back (troubleshooting toggle).
     */
    stop() {
        if (!this._enabled) return;
        this._enabled = false;
        if (this._observer) this._observer.disconnect();
        if (this._headObserver) this._headObserver.disconnect();
        this._observer = null;
        this._headObserver = null;
        this._restoreAll();
    }

    /**
     * Put every pruned rule back, then prune again for the current attributes.
     */
    refresh() {
        const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
        this._restoreAll();
        const sheets = document.styleSheets;
        for (let i = 0; i < sheets.length; i++) this._pruneSheet(sheets[i]);
        this._stats.runs++;
        this._stats.ms = typeof performance !== 'undefined' ? +(performance.now() - t0).toFixed(1) : 0;
        log.debug(`Pruned ${this._removed.length} rules, rewrote ${this._rewritten.length} in ${this._stats.ms} ms`);
    }

    /** @returns {{runs: number, removed: number, rewritten: number, ms: number}} */
    get stats() {
        return { ...this._stats, removed: this._removed.length, rewritten: this._rewritten.length };
    }

    _restoreAll() {
        // Reverse deletion order puts every rule back at its original index
        for (let i = this._removed.length - 1; i >= 0; i--) {
            const r = this._removed[i];
            try {
                r.parent.insertRule(r.cssText, r.index);
            } catch (e) {
                log.warn('Could not restore rule', e);
            }
        }
        this._removed = [];
        for (let i = this._rewritten.length - 1; i >= 0; i--) {
            const r = this._rewritten[i];
            try {
                r.rule.selectorText = r.selectorText;
            } catch (_) {
                // Detached rule (sheet removed) — nothing to restore
            }
        }
        this._rewritten = [];
    }

    _pruneSheet(sheet) {
        let rules;
        try {
            rules = sheet.cssRules;
        } catch (_) {
            return; // cross-origin
        }
        if (!rules) return;
        // Chromium 85 crashes (STATUS_ACCESS_VIOLATION) if deleteRule() is called on
        // a stylesheet containing a @property (CSSPropertyRule) rule.
        if (typeof CSSPropertyRule === 'function') {
            for (let i = 0; i < rules.length; i++) {
                if (rules[i] instanceof CSSPropertyRule) return;
            }
        }
        this._pruneList(sheet, rules, document.documentElement);
    }

    _pruneList(parent, rules, root) {
        // Walk backwards so deletions keep earlier indices valid
        for (let i = rules.length - 1; i >= 0; i--) {
            const rule = rules[i];
            if (rule.type === 1) {
                const text = rule.selectorText;
                if (!text || text.indexOf('html') === -1) continue;
                const selectors = splitSelectors(text);
                const live = selectors.filter((s) => isLive(root, s));
                if (live.length === selectors.length) continue;
                if (live.length === 0) {
                    this._removed.push({ parent, index: i, cssText: rule.cssText });
                    parent.deleteRule(i);
                } else {
                    this._rewritten.push({ rule, selectorText: text });
                    rule.selectorText = live.join(', ');
                }
            } else if (rule.cssRules && (rule.type === 4 || rule.type === 12)) {
                // @media / @supports
                this._pruneList(rule, rule.cssRules, root);
            }
        }
    }
}

export const cssPruner = new CssPruner();
export { splitSelectors, isLive };
export default cssPruner;
