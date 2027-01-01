import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/components/TrailerPlayer.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export (?:default TrailerPlayer;|(?=class ))/gm, '');

function loadPlayer(globals = {}) {
    return vm.runInNewContext(source + '\nTrailerPlayer', {
        Component: class {
            mount() {}
        },
        document: { body: {}, createElement: () => ({ setAttribute() {} }) },
        PlayerSettings: { canUseTrailerProxy: () => false },
        focusManager: { getFocused: () => null },
        URLSearchParams,
        console: { warn() {} },
        ...globals
    });
}

test('saved proxy preference resolves to the iframe player without a TV service', () => {
    const TrailerPlayer = loadPlayer();
    const player = TrailerPlayer.show([{ Url: 'https://youtu.be/6RLJbzf_qrE' }]);
    assert.equal(player._preferProxy, false);
});

test('macOS trailer playback passes only the video ID to the native player', async () => {
    const calls = [];
    const TrailerPlayer = loadPlayer({
        window: {
            __TAURI_INTERNALS__: { invoke: async (name, args) => calls.push([name, args.videoId]) }
        }
    });
    const player = { _loadId: 1, _close: () => calls.push('close') };
    await TrailerPlayer.prototype._openMacOSTrailer.call(player, '6RLJbzf_qrE');
    assert.deepEqual(calls, [['open_youtube_trailer', '6RLJbzf_qrE'], 'close']);
});

test('a failed macOS playback request shows the player error', async () => {
    const TrailerPlayer = loadPlayer({
        window: {
            __TAURI_INTERNALS__: { invoke: async () => { throw new Error('Could not open the window'); } }
        }
    });
    const errors = [];
    const player = { _loadId: 1, _showPlaybackError: (error) => errors.push(error) };
    await TrailerPlayer.prototype._openMacOSTrailer.call(player, '6RLJbzf_qrE');
    assert.deepEqual(errors, ['Error: Could not open the window']);
});

test('trailer queue renders a YouTube thumbnail and a fallback for other URLs', () => {
    const TrailerPlayer = loadPlayer({
        document: {
            createElement(tag) {
                if (tag !== 'a') return {};
                return {
                    set href(url) {
                        const { hostname, pathname, search } = new URL(url);
                        Object.assign(this, { hostname, pathname, search });
                    }
                };
            }
        },
        i18n: { t: (key) => key }
    });
    const player = Object.assign(Object.create(TrailerPlayer.prototype), {
        _trailers: [
            { Name: 'YouTube trailer', Url: 'https://youtu.be/6RLJbzf_qrE' },
            { Name: 'Other trailer', Url: 'https://example.com/trailer' }
        ],
        _currentIndex: 0,
        _overlaysContainer: { appendChild() {} }
    });
    player._renderQueueModal();
    assert.match(player._queueModalOverlay.innerHTML, /i\.ytimg\.com\/vi\/6RLJbzf_qrE\/mqdefault\.jpg/);
    assert.match(player._queueModalOverlay.innerHTML, /media-fallback-name">Other trailer/);
});

test('YouTube iframe receives the actual web origin and an iframe-specific referrer policy', () => {
    const host = { id: 'yt-player-host', parentNode: { replaceChild() {} } };
    const attributes = {};
    let iframe;
    const TrailerPlayer = loadPlayer({
        document: { createElement: () => ({ setAttribute: (key, value) => { attributes[key] = value; } }) },
        window: {
            location: { host: 'jellyfin.example:8443', protocol: 'https:' },
            YT: { Player: class { constructor(element) { iframe = element; } } }
        }
    });
    TrailerPlayer.prototype._createYTPlayer.call({ _overlay: { querySelector: () => host } }, '6RLJbzf_qrE');
    const url = new URL(iframe.src);
    assert.equal(url.origin, 'https://www.youtube.com');
    assert.equal(url.searchParams.get('origin'), 'https://jellyfin.example:8443');
    assert.equal(url.searchParams.get('autoplay'), '0');
    assert.equal(url.searchParams.get('vq'), 'hd1080');
    assert.equal(url.searchParams.get('disablekb'), '1');
    assert.equal(iframe.tabIndex, -1);
    assert.equal(attributes.referrerpolicy, 'strict-origin-when-cross-origin');
});

test('iframe player requests HD before starting playback', () => {
    const TrailerPlayer = loadPlayer({ setTimeout() {} });
    const calls = [];
    const target = {
        getAvailableQualityLevels: () => ['medium', 'hd1080'],
        setPlaybackQuality: (quality) => calls.push(quality),
        playVideo: () => calls.push('play')
    };
    const player = Object.assign(Object.create(TrailerPlayer.prototype), {
        _ytPlayer: target,
        _startProgressUpdate() {},
        _disableCaptions() {}
    });
    player._onYTReady({ target });
    assert.deepEqual(calls, ['hd1080', 'play']);
});

test('unreachable TV service falls back before creating a loopback iframe', async () => {
    const TrailerPlayer = loadPlayer();
    let fallback;
    await TrailerPlayer.prototype._initProxyPlayer.call({
        _loadId: 1,
        _isProxy: true,
        _waitForProxy: async () => false,
        _fallBackFromProxy: (reason) => { fallback = reason; }
    }, '6RLJbzf_qrE');
    assert.equal(fallback, 'Loopback service unavailable');
});

test('TV readiness result is discarded when a trailer has been closed or replaced', async () => {
    const TrailerPlayer = loadPlayer();
    const player = {
        _loadId: 1,
        _isProxy: true,
        async _waitForProxy() {
            this._loadId++;
            return true;
        }
    };
    await TrailerPlayer.prototype._initProxyPlayer.call(player, '6RLJbzf_qrE');
    assert.equal(player._proxyIframe, undefined);
});

test('reachable TV service opens the player at the health probe origin', async () => {
    const TrailerPlayer = loadPlayer({ window: { addEventListener() {}, removeEventListener() {} } });
    const iframe = {};
    const container = { classList: { remove() {} } };
    const player = {
        _loadId: 1,
        _isProxy: true,
        _waitForProxy: async () => true,
        _overlay: { querySelector: (selector) => selector === '#ytProxyIframe' ? iframe : container }
    };
    await TrailerPlayer.prototype._initProxyPlayer.call(player, '6RLJbzf_qrE');
    assert.match(container.innerHTML, /src="http:\/\/127\.0\.0\.1:8123\/player\.html\?videoId=6RLJbzf_qrE"/);
    assert.match(container.innerHTML, /tabindex="-1"/);
    assert.equal(player._proxyIframe, iframe);
});
