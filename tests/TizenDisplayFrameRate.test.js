import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

// Minimal DOM: a body that records children and <video> elements whose events
// the test fires by hand.
const videos = [];
const body = {
    children: [],
    appendChild(node) {
        node.parentNode = body;
        body.children.push(node);
        return node;
    },
    removeChild(node) {
        body.children = body.children.filter((n) => n !== node);
        node.parentNode = null;
    }
};

function createVideo() {
    const listeners = {};
    const video = {
        tagName: 'VIDEO',
        attrs: {},
        played: 0,
        paused: 0,
        parentNode: null,
        setAttribute(k, v) {
            this.attrs[k] = v;
        },
        removeAttribute(k) {
            delete this.attrs[k];
            if (k === 'src') this.src = '';
        },
        addEventListener(type, fn) {
            (listeners[type] = listeners[type] || []).push(fn);
        },
        fire(type) {
            (listeners[type] || []).forEach((fn) => fn());
        },
        play() {
            this.played++;
            return Promise.resolve();
        },
        pause() {
            this.paused++;
        },
        load() {}
    };
    videos.push(video);
    return video;
}

globalThis.window = globalThis.window || {};
globalThis.window.location = { href: 'file:///opt/app/index.html#/home', protocol: 'file:', hash: '#/home' };
globalThis.document = {
    body,
    documentElement: { classList: { add() {}, remove() {} } },
    createElement: (tag) => (tag === 'video' ? createVideo() : { setAttribute() {}, style: {} }),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {}
};

const { default: TizenAdapter } = await import('../src/tizen/TizenAdapter.js');

function tizenAdapterForTest() {
    const adapter = new TizenAdapter();
    adapter._isTizen = true;
    return adapter;
}

test('Tizen 60 Hz clip: plays the packaged clip hidden and removes it after a moment', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        videos.length = 0;
        const adapter = tizenAdapterForTest();

        assert.equal(adapter.restoreUiFrameRate(), true);
        assert.equal(videos.length, 1);
        const video = videos[0];
        assert.equal(video.src, 'file:///opt/app/assets/warmup.mp4');
        assert.equal(video.muted, true);
        assert.match(video.attrs.style, /width:2px;height:2px;opacity:0\.01/);
        assert.equal(body.children.includes(video), true);
        assert.equal(adapter.restoreUiFrameRate(), false, 'only one clip at a time');

        video.fire('playing');
        mock.timers.tick(599);
        assert.equal(body.children.includes(video), true, 'keeps playing for a moment');
        mock.timers.tick(1);
        assert.equal(body.children.includes(video), false, 'removed after the play hold');
        assert.equal(video.paused, 1);
        assert.equal(video.src, '');
        assert.equal(adapter._frameRateClip, null);
    } finally {
        mock.timers.reset();
    }
});

test('Tizen 60 Hz clip: runs after the first screen and after playback, never during it', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        videos.length = 0;
        const adapter = tizenAdapterForTest();

        adapter._onNavigateForFrameRate('/home');
        adapter._onNavigateForFrameRate('/library/abc');
        mock.timers.tick(1500);
        assert.equal(videos.length, 1, 'once for the first screen');
        videos[0].fire('playing');
        mock.timers.tick(600);

        adapter._onNavigateForFrameRate('/details/abc');
        mock.timers.tick(1500);
        assert.equal(videos.length, 1, 'not again on ordinary navigation');

        adapter._onNavigateForFrameRate('/player/abc');
        mock.timers.tick(1500);
        assert.equal(videos.length, 1, 'not on the player route');

        adapter._onNavigateForFrameRate('/details/abc');
        mock.timers.tick(1500);
        assert.equal(videos.length, 2, 'again after leaving the player');

        // Starting playback while the clip runs stops it at once
        adapter._onNavigateForFrameRate('/player/abc');
        assert.equal(body.children.includes(videos[1]), false);
        assert.equal(adapter._frameRateClip, null);
    } finally {
        mock.timers.reset();
    }
});

test('Tizen 60 Hz clip: skipped off Tizen, on the player route and during the boot warmup', () => {
    videos.length = 0;
    const offTizen = new TizenAdapter();
    offTizen._isTizen = false;
    assert.equal(offTizen.restoreUiFrameRate(), false);

    const warming = tizenAdapterForTest();
    warming._warmupActive = true;
    assert.equal(warming.restoreUiFrameRate(), false);

    window.location.hash = '#/player/abc';
    try {
        assert.equal(tizenAdapterForTest().restoreUiFrameRate(), false);
    } finally {
        window.location.hash = '#/home';
    }
    assert.equal(videos.length, 0);
});
