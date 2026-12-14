import assert from 'node:assert/strict';
import test from 'node:test';

// Define global browser shims for Node testing if absent
if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
        location: { hash: '', origin: 'http://localhost' }
    };
}
if (typeof globalThis.localStorage === 'undefined') {
    const map = new Map();
    globalThis.localStorage = {
        getItem: (k) => map.get(k) ?? null,
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        clear: () => map.clear()
    };
}
if (typeof globalThis.__APP_VERSION__ === 'undefined') {
    globalThis.__APP_VERSION__ = '1.0.0';
}

const { i18n } = await import('../src/utils/i18n.js');
const { compareText, sortByLabel } = await import('../src/utils/TextCollation.js');

/**
 * ============================================================================
 * Unit Tests: Locale-Aware Text Comparison
 * ============================================================================
 * Verifies that compareText orders names by the UI language through
 * Intl.Collator (pinyin, Cyrillic alphabet, hangul, gojūon, Spanish ñ,
 * natural numbers), and falls back to localeCompare and then code points on
 * runtimes without a usable Intl.
 * ============================================================================
 */

function sortedIn(lang, values) {
    i18n.currentLang = lang;
    return values.slice().sort(compareText);
}

test('compareText: Chinese names follow pinyin order', () => {
    assert.deepEqual(sortedIn('zh-cn', ['中国机长', '长江七号', '八佰', '阿凡达']), [
        '阿凡达',
        '八佰',
        '长江七号',
        '中国机长'
    ]);
});

test('compareText: Russian names follow the Cyrillic alphabet', () => {
    assert.deepEqual(sortedIn('ru', ['Яблоко', 'Жмурки', 'Аватар', 'Ёлки', 'Бой']), [
        'Аватар',
        'Бой',
        'Ёлки',
        'Жмурки',
        'Яблоко'
    ]);
});

test('compareText: Korean names follow hangul order', () => {
    assert.deepEqual(sortedIn('ko', ['하늘', '사랑', '가족', '나비']), ['가족', '나비', '사랑', '하늘']);
});

test('compareText: Japanese kana follow gojūon order', () => {
    assert.deepEqual(sortedIn('ja', ['ん', 'わたし', 'さくら', 'かぜ', 'あした']), [
        'あした',
        'かぜ',
        'さくら',
        'わたし',
        'ん'
    ]);
});

test('compareText: Spanish sorts ñ after n', () => {
    assert.deepEqual(sortedIn('es', ['Ñandú', 'Oro', 'Mañana', 'Nadie', 'Manzana']), [
        'Manzana',
        'Mañana',
        'Nadie',
        'Ñandú',
        'Oro'
    ]);
});

test('compareText: Arabic names follow the Arabic alphabet', () => {
    assert.deepEqual(sortedIn('ar', ['يد', 'شمس', 'باب', 'أسد', 'كتاب']), [
        'أسد',
        'باب',
        'شمس',
        'كتاب',
        'يد'
    ]);
});

test('compareText: numbers compare naturally and case is ignored', () => {
    assert.deepEqual(sortedIn('en-us', ['episode 10', 'Episode 2', 'Episode 1']), [
        'Episode 1',
        'Episode 2',
        'episode 10'
    ]);
});

test('compareText: null and undefined compare as empty strings', () => {
    i18n.currentLang = 'en-us';
    assert.equal(compareText(null, undefined), 0);
    assert.ok(compareText(undefined, 'a') < 0);
});

test('compareText: an invalid language tag falls back to localeCompare', () => {
    assert.deepEqual(sortedIn('not a tag!', ['b', 'a', 'c']), ['a', 'b', 'c']);
});

test('compareText: without Intl it falls back to localeCompare, then to code points', () => {
    const savedIntl = globalThis.Intl;
    const savedLocaleCompare = String.prototype.localeCompare;
    try {
        globalThis.Intl = undefined;
        // A language change rebuilds the cached comparator
        assert.deepEqual(sortedIn('fr', ['b', 'a', 'c']), ['a', 'b', 'c']);

        String.prototype.localeCompare = () => {
            throw new Error('unsupported');
        };
        assert.deepEqual(sortedIn('de', ['b', 'B', 'a']), ['B', 'a', 'b']);
    } finally {
        globalThis.Intl = savedIntl;
        String.prototype.localeCompare = savedLocaleCompare;
        i18n.currentLang = 'en-us';
    }
});

test('sortByLabel: filter options are sorted by label without mutating the input', () => {
    i18n.currentLang = 'zh-cn';
    const genres = [
        { label: '喜剧', value: '喜剧', type: 'multi' },
        { label: 'Anime', value: 'Anime', type: 'multi' },
        { label: '动作', value: '动作', type: 'multi' },
        { label: '剧情', value: '剧情', type: 'multi' }
    ];
    const sorted = sortByLabel(genres);

    assert.deepEqual(
        sorted.map((g) => g.label),
        // CLDR zh orders Han before Latin
        ['动作', '剧情', '喜剧', 'Anime']
    );
    assert.equal(genres[0].label, '喜剧', 'input order is preserved');
    assert.deepEqual(sortByLabel(null), []);
    assert.deepEqual(sortByLabel(undefined), []);
    i18n.currentLang = 'en-us';
});
