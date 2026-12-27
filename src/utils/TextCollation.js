/**
 * ============================================================================
 * Litefin - Locale-Aware Text Comparison
 * ============================================================================
 * Orders display names the way the current UI language does (pinyin for
 * Chinese, alphabet order for Cyrillic, gojūon for kana, natural numbers),
 * using the platform's ICU through Intl.Collator. Only for lists the client
 * holds in full; paged server lists keep the server's order.
 * ============================================================================
 */

import { i18n } from './i18n.js';

let cachedLang = null;
let cachedCompare = null;

function codePointCompare(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

/*
 * Old TV runtimes may lack Intl, reject the language tag, or ship trimmed ICU
 * data (webOS 26 has no Belarusian collation, for example). Without data for
 * the language Intl.Collator falls back to the root collation, which still
 * orders each script by its own alphabet; without Intl at all, localeCompare
 * and finally code points are used.
 */
function buildCompare(lang) {
    try {
        if (typeof Intl === 'object' && Intl !== null && typeof Intl.Collator === 'function') {
            return new Intl.Collator(lang || undefined, { numeric: true, sensitivity: 'base' }).compare;
        }
    } catch (err) {
        // Invalid language tag or unusable Intl: fall through
    }
    try {
        // Try localeCompare with the UI language and natural-sort options before bare localeCompare
        const tag = lang || undefined;
        const opts = { numeric: true, sensitivity: 'base' };
        'a'.localeCompare('b', tag, opts);
        return (a, b) => a.localeCompare(b, tag, opts);
    } catch (err) {
        // Locale tag or options unsupported by localeCompare: fall through
    }
    try {
        'a'.localeCompare('b');
        return (a, b) => a.localeCompare(b);
    } catch (err) {
        // localeCompare unavailable: fall through
    }
    return codePointCompare;
}

/**
 * Compare two display strings in the current UI language.
 * @param {*} a - First value (null/undefined compare as empty)
 * @param {*} b - Second value (null/undefined compare as empty)
 * @returns {number} Negative, zero or positive, as Array.prototype.sort expects
 */
export function compareText(a, b) {
    const lang = i18n.currentLang;
    if (cachedCompare === null || lang !== cachedLang) {
        cachedLang = lang;
        cachedCompare = buildCompare(lang);
    }
    return cachedCompare(a == null ? '' : String(a), b == null ? '' : String(b));
}

/**
 * Sort option items ({ label, ... }) by label in the current UI language.
 * @param {Array<{label: string}>} items - Items to sort (not modified)
 * @returns {Array<{label: string}>} A new, sorted array
 */
export function sortByLabel(items) {
    if (!Array.isArray(items)) return [];
    return items.slice().sort((a, b) => compareText(a.label, b.label));
}
