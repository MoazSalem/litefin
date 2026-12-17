import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { AUDIO_FALLBACK_STORAGE_KEYS } from '../src/utils/AudioFallbackConfig.js';

// Extract the relevant functions directly from StreamUtils.js source without
// pulling in the browser/CSS DOM tree. These helpers moved out of
// JellyfinPlayer.js into StreamUtils.js so DetailsPage and PrewarmManager can
// evaluate streams without bundling the player engine; the raw-source-slice
// strategy avoids executing their module graph (PlayerSettings/DeviceProfile/
// StorageService hit browser APIs on import), so the sliced code runs on
// plain VM stubs instead.
const source = readFileSync(new URL('../src/player/core/StreamUtils.js', import.meta.url), 'utf8');

function setup(settings = {}, caps = {}, initialStorage = {}, platform = { isTizen: true, isWebOS: false }) {
    const defaultCaps = {
        dts: false,
        truehd: false,
        ac3: true,
        eac3: true,
        opus: true,
        mp2: false,
        maxAudioChannels: 8,
        ...caps
    };

    const currentSettings = {
        preferDirectPlayAudio: true,
        enableTrueHd: 'auto',
        enableDts: 'auto',
        enableEac3: 'auto',
        enableMp2: 'auto',
        enableFlacInVideo: false,
        ...settings
    };

    const storageMap = new Map(Object.entries(initialStorage));

    const context = vm.createContext({
        PlayerSettings: {
            get: (key) => currentSettings[key],
            set: (key, val) => { currentSettings[key] = val; }
        },
        getDeviceCapabilities: () => defaultCaps,
        platformInfo: platform,
        AUDIO_FALLBACK_STORAGE_KEYS,
        storage: {
            getItem: (key) => storageMap.get(key) || null,
            setItem: (key, val) => storageMap.set(key, val),
            removeItem: (key) => storageMap.delete(key)
        },
        // StreamUtils guards these behind runtime conditions that never fire
        // in this suite (MediaHelper only runs with a TranscodingUrl present;
        // languageManager checks typeof at each call site), but stubs keep
        // the extracted source runnable without their module imports.
        // MediaHelper stub returns realistic transcode status when provided on mediaSource
        MediaHelper: {
            getTranscodeStatus: (ms) => ms?._transcodeStatus || { isVideoDirect: true, isAudioDirect: true }
        },
        languageManager: { normalizeLanguage: (lang) => lang },
        log: {
            info() {},
            debug() {},
            warn() {},
            error() {}
        }
    });

    // Run the exported functions in the VM context
    const normalizedSource = source.replace(/\r\n/g, '\n');
    const code = `
        // isTrueHdSupported and doesAudioTrackRequireDirectStream are the first
        // and last exports of StreamUtils.js - slice from the capability
        // helper to EOF (everything in between is side-effect-free function
        // source; the module-level log singleton lives before the slice and
        // the context provides a stub of the same name).
        ${normalizedSource.slice(
            normalizedSource.indexOf('export const isTrueHdSupported =')
        ).replace(/export /g, '')}

        ({ isTrueHdSupported, isDtsSupported, isAudioTrackNativelyPlayable, resolveBestAudioStream, doesAudioTrackRequireDirectStream });
    `;

    return vm.runInContext(code, context);
}

test('isAudioTrackNativelyPlayable correctly identifies codec capabilities', () => {
    const { isAudioTrackNativelyPlayable } = setup({
        enableTrueHd: 'disable',
        enableDts: 'disable',
        enableFlacInVideo: false
    });

    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'truehd' }), false);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'dts' }), false);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'dca' }), false);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'flac' }), false);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'aac' }), true);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'ac3' }), true);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'eac3' }), true);
});

test('resolveBestAudioStream selects AC3 5.1 when default is TrueHD 7.1', () => {
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: true,
        enableTrueHd: 'disable'
    });

    const mediaSource = {
        Id: 'ms1',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 2, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'spa', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    assert.strictEqual(best.Index, 1, 'Should select English AC3 5.1 instead of TrueHD 7.1');
    assert.strictEqual(best.Codec, 'ac3');
});

test('resolveBestAudioStream avoids commentary track in same language', () => {
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: true,
        enableDts: 'disable'
    });

    const mediaSource = {
        Id: 'ms2',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'dts', Channels: 6, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'eng', Title: 'Director Commentary', IsDefault: false },
            { Index: 2, Type: 'Audio', Codec: 'eac3', Channels: 6, Language: 'eng', Title: 'Surround 5.1', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.strictEqual(best.Index, 2, 'Should prefer EAC3 5.1 over AAC Commentary');
});

test('resolveBestAudioStream keeps default track if already natively playable', () => {
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: true
    }, { maxAudioChannels: 2 });

    const mediaSource = {
        Id: 'ms3',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.strictEqual(best.Index, 0, 'Should keep standard default track when it is already playable');
});

test('resolveBestAudioStream respects preferDirectPlayAudio=false', () => {
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: false,
        enableTrueHd: 'disable'
    });

    const mediaSource = {
        Id: 'ms4',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.strictEqual(best.Index, 0, 'Should return default TrueHD track when setting is disabled');
});

test('resolveBestAudioStream selects DTS-HD MA over AC3 backup when TrueHD default is disabled and DTS is enabled', () => {
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: true,
        enableTrueHd: 'disable',
        enableDts: 'enable'
    });

    const mediaSource = {
        Id: 'ms-truehd-dts-ac3',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'dts-hd ma', Channels: 8, Language: 'eng', IsDefault: false },
            { Index: 2, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    assert.strictEqual(best.Index, 1, 'Should select DTS-HD MA (Index 1) instead of AC3 backup (Index 2)');
    assert.strictEqual(best.Codec, 'dts-hd ma');
});

test('resolveBestAudioStream upgrades from AC3 compatibility track to DTS-HD MA in same language when DTS is enabled', () => {
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: true,
        enableDts: 'enable'
    });

    const mediaSource = {
        Id: 'ms-dts-ac3-default',
        DefaultAudioStreamIndex: 1,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'dts-hd ma', Channels: 8, Language: 'eng', IsDefault: false },
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: true } // Compatibility track flagged default by encoder
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    assert.strictEqual(best.Index, 0, 'Should upgrade to DTS-HD MA (Index 0) instead of settling for default AC3 (Index 1)');
});

test('resolveBestAudioStream falls back to AC3 when DTS is disabled and default is DTS', () => {
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: true,
        enableDts: 'disable'
    });

    const mediaSource = {
        Id: 'ms-dts-disabled',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'dts', Channels: 6, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    assert.strictEqual(best.Index, 1, 'Should fall back to AC3 (Index 1) when DTS is disabled');
});

test('doesAudioTrackRequireDirectStream: Avatar (DTS default track) plays DirectPlay without remux', () => {
    const { doesAudioTrackRequireDirectStream } = setup({
        enableDts: 'enable',
        enableTrueHd: 'disable'
    });

    const mediaSource = {
        Id: 'avatar-source',
        MediaStreams: [
            { Index: 2, Type: 'Audio', Codec: 'dts', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    // Requested track is Index 2 (DTS), which is container track 0 (physical default)
    const requiresRemux = doesAudioTrackRequireDirectStream(mediaSource, 2, 'webos');
    assert.strictEqual(requiresRemux, false, 'Default DTS track should play DirectPlay natively without remuxing');
});

test('doesAudioTrackRequireDirectStream: Edge of Tomorrow (non-default DTS track) requires DirectStream remux on WebOS', () => {
    const { doesAudioTrackRequireDirectStream } = setup({
        enableDts: 'auto',
        enableTrueHd: 'disable'
    });

    const mediaSource = {
        Id: 'edge-of-tomorrow-source',
        MediaStreams: [
            { Index: 2, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 4, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 5, Type: 'Audio', Codec: 'dts', Channels: 8, Language: 'eng', IsDefault: false }
        ]
    };

    // Requested track is Index 5 (DTS).
    // Physical container default is Index 3 (first playable track since TrueHD is disabled).
    // Because DTS is dropped from Chromium audioTracks, WebOS cannot switch in DirectPlay!
    const requiresRemux = doesAudioTrackRequireDirectStream(mediaSource, 5, 'webos');
    assert.strictEqual(requiresRemux, true, 'Non-default DTS track must require DirectStream remux to prevent AC3 downgrade');
});

test('doesAudioTrackRequireDirectStream: Multi-audio AC3 tracks do NOT require remux (native audioTracks supported)', () => {
    const { doesAudioTrackRequireDirectStream } = setup();

    const mediaSource = {
        Id: 'multi-ac3-source',
        MediaStreams: [
            { Index: 2, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: true },
            { Index: 3, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'spa', IsDefault: false }
        ]
    };

    // Requested track is Spanish AC3 (Index 3). AC3 is supported in Chromium audioTracks.
    const requiresRemux = doesAudioTrackRequireDirectStream(mediaSource, 3, 'webos');
    assert.strictEqual(requiresRemux, false, 'Standard AC3 tracks switch natively via HTML5 audioTracks without remuxing');
});

test('webOS MKV can negotiate Direct Play for selected E-AC-3 5.1 with an E-AC-3 7.1 default', () => {
    const { doesAudioTrackRequireDirectStream } = setup({ allowedAudioChannels: 6 }, { maxAudioChannels: 6 });
    const mediaSource = {
        Container: 'mkv',
        DefaultAudioStreamIndex: 2,
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'eac3', Channels: 8, IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'eac3', Channels: 6 }
        ]
    };

    assert.equal(doesAudioTrackRequireDirectStream(mediaSource, 2, 'webos'), false);
    assert.equal(doesAudioTrackRequireDirectStream(mediaSource, 1, 'webos'), true);
    assert.equal(doesAudioTrackRequireDirectStream(mediaSource, 2, 'html5'), true);
    for (const Codec of ['dts', 'truehd']) {
        mediaSource.MediaStreams[0].Codec = Codec;
        assert.equal(doesAudioTrackRequireDirectStream(mediaSource, 2, 'webos'), false);
        assert.equal(doesAudioTrackRequireDirectStream(mediaSource, 2, 'html5'), true);
    }
});

test('doesAudioTrackRequireDirectStream: Tizen AVPlay does NOT require remux (hardware demuxing)', () => {
    const { doesAudioTrackRequireDirectStream } = setup({
        enableDts: 'enable'
    });

    const mediaSource = {
        Id: 'tizen-source',
        MediaStreams: [
            { Index: 2, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 5, Type: 'Audio', Codec: 'dts', Channels: 8, Language: 'eng', IsDefault: false }
        ]
    };

    const requiresRemux = doesAudioTrackRequireDirectStream(mediaSource, 5, 'avplay');
    assert.strictEqual(requiresRemux, false, 'Tizen AVPlay uses native hardware demuxing and does not need remuxing');
});

test('doesAudioTrackRequireDirectStream: Movi backend does NOT require remux (WASM demuxing)', () => {
    const { doesAudioTrackRequireDirectStream } = setup({
        enableDts: 'enable'
    });

    const mediaSource = {
        Id: 'movi-source',
        MediaStreams: [
            { Index: 2, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 5, Type: 'Audio', Codec: 'dts', Channels: 8, Language: 'eng', IsDefault: false }
        ]
    };

    const requiresRemux = doesAudioTrackRequireDirectStream(mediaSource, 5, 'movi');
    assert.strictEqual(requiresRemux, false, 'Movi backend uses internal WASM demuxing and does not need remuxing');
});

test('isAudioTrackNativelyPlayable respects allowedAudioChannels setting', () => {
    // -------------------------------------------------------------------------
    // User configured max channels to 6 (5.1 surround)
    // -------------------------------------------------------------------------
    const { isAudioTrackNativelyPlayable } = setup({
        allowedAudioChannels: 6
    });

    // 8 channels (7.1) should not be considered natively playable without transcode
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'eac3', Channels: 8 }), false);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'aac', Channels: 8 }), false);

    // 6 channels (5.1) and 2 channels (stereo) are within limits and natively playable
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'eac3', Channels: 6 }), true);
    assert.strictEqual(isAudioTrackNativelyPlayable({ Codec: 'aac', Channels: 2 }), true);
});

test('webOS Auto allows E-AC-3 7.1 and native selection of an alternate 5.1 track', () => {
    const webOS = { isWebOS: true };
    const caps = { maxAudioChannels: 6 };
    const auto = setup({ allowedAudioChannels: -1 }, caps, {}, webOS);
    const limited = setup({ allowedAudioChannels: 6 }, caps, {}, webOS);
    const defaultTrack = { Index: 1, Type: 'Audio', Codec: 'eac3', Channels: 8, IsDefault: true };
    const selectedTrack = { Index: 2, Type: 'Audio', Codec: 'eac3', Channels: 6 };
    const source = { Container: 'mkv', MediaStreams: [defaultTrack, selectedTrack] };

    assert.equal(auto.isAudioTrackNativelyPlayable(defaultTrack, source, 'webos'), true);
    assert.equal(auto.isAudioTrackNativelyPlayable(defaultTrack, source), true);
    assert.equal(auto.isAudioTrackNativelyPlayable(defaultTrack, source, 'html5'), false);
    assert.equal(auto.isAudioTrackNativelyPlayable({ Codec: 'aac', Channels: 8 }, source, 'webos'), false);
    assert.equal(auto.doesAudioTrackRequireDirectStream(source, 2, 'webos'), false);
    assert.equal(limited.isAudioTrackNativelyPlayable(defaultTrack, source, 'webos'), false);
});

test('resolveBestAudioStream selects 5.1 track when default track is 7.1 and max channels is 5.1', () => {
    // -------------------------------------------------------------------------
    // When allowedAudioChannels is 6, resolveBestAudioStream should avoid the
    // 7.1 track and auto-select the 5.1 track in the matching language
    // -------------------------------------------------------------------------
    const { resolveBestAudioStream } = setup({
        preferDirectPlayAudio: true,
        allowedAudioChannels: 6
    });

    const mediaSource = {
        Id: 'source-71',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'eac3', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    assert.strictEqual(best.Index, 1, 'Should select English AC3 5.1 instead of EAC3 7.1');
});

// ============================================================================
// ExoPlayer Multi-Audio & DirectPlay Track Tests
// ============================================================================

test('doesAudioTrackRequireDirectStream returns false for exoplayer backend across all codecs', () => {
    // -------------------------------------------------------------------------
    // ExoPlayer runs natively via Android Media3 and demuxes multi-channel /
    // multi-track MKV/MP4 containers in hardware. It never requires server remuxing
    // to toggle audio tracks.
    // -------------------------------------------------------------------------
    const { doesAudioTrackRequireDirectStream } = setup();

    const mediaSource = {
        Id: 'mkv-multi-audio',
        MediaStreams: [
            { Index: 0, Type: 'Video', Codec: 'h264' },
            { Index: 1, Type: 'Audio', Codec: 'dts', Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'truehd', Language: 'jpn', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'flac', Language: 'fra', IsDefault: false }
        ]
    };

    // All tracks should return false (no server direct-stream remux required)
    assert.strictEqual(
        doesAudioTrackRequireDirectStream(mediaSource, 1, 'exoplayer'),
        false,
        'ExoPlayer backend must not require direct stream for default DTS track'
    );
    assert.strictEqual(
        doesAudioTrackRequireDirectStream(mediaSource, 2, 'exoplayer'),
        false,
        'ExoPlayer backend must not require direct stream for secondary TrueHD track'
    );
    assert.strictEqual(
        doesAudioTrackRequireDirectStream(mediaSource, 3, 'exoplayer'),
        false,
        'ExoPlayer backend must not require direct stream for FLAC track'
    );
});

test('isAudioTrackNativelyPlayable treats advanced audio tracks as playable on exoplayer', () => {
    // -------------------------------------------------------------------------
    // Advanced backends like ExoPlayer have full hardware and software decoding
    // for rich codecs without browser-level Chromium audio pipeline constraints.
    // -------------------------------------------------------------------------
    const { isAudioTrackNativelyPlayable } = setup();

    assert.strictEqual(
        isAudioTrackNativelyPlayable({ Codec: 'truehd' }, null, 'exoplayer'),
        true,
        'ExoPlayer backend should treat TrueHD as playable'
    );
    assert.strictEqual(
        isAudioTrackNativelyPlayable({ Codec: 'dts' }, null, 'exoplayer'),
        true,
        'ExoPlayer backend should treat DTS as playable'
    );
    assert.strictEqual(
        isAudioTrackNativelyPlayable({ Codec: 'flac' }, null, 'exoplayer'),
        true,
        'ExoPlayer backend should treat FLAC as playable'
    );
});

// ============================================================================
// Fallback Audio Language Tests (ordered priority chain: primary -> fallback 1..3)
// ============================================================================

test('C1: uses first matching fallback when the preferred language is absent from the media', () => {
    // Preferred = fra (absent). Fallbacks: eng (present), deu (present, lower priority).
    const { resolveBestAudioStream } = setup(
        { preferDirectPlayAudio: true },
        {},
        { 'pref:audioLang': 'fra', 'pref:audioLangFallback1': 'eng', 'pref:audioLangFallback2': 'deu' }
    );

    const mediaSource = {
        Id: 'ms-fallback-1',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'eng', IsDefault: false },
            { Index: 2, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'deu', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    // Preferred (fra) is absent -> fall to fallback1 (eng). Higher-priority eng must beat deu.
    assert.strictEqual(best.Language, 'eng', 'Should select the first matching fallback language (eng)');
    // Within the eng pool, prefer the higher-fidelity AC3 5.1 track over AAC stereo.
    assert.strictEqual(best.Index, 0, 'Should pick the best-quality track within the fallback language');
});

test('C2: primary preferred language present => unchanged behavior (fallback not consulted)', () => {
    // Preferred = fra (present). Fallback eng (also present) must be ignored.
    const { resolveBestAudioStream } = setup(
        { preferDirectPlayAudio: true },
        {},
        { 'pref:audioLang': 'fra', 'pref:audioLangFallback1': 'eng' }
    );

    const mediaSource = {
        Id: 'ms-fallback-2',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'fra', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    assert.strictEqual(best.Language, 'fra', 'Should keep the preferred language when it is present');
    assert.strictEqual(best.Index, 0, 'Fallback languages must not alter the selection when the primary matches');
});

test('C3: no primary nor any fallback match => existing default (Branch B) behavior preserved', () => {
    // Preferred = fra, fallback = deu. Media has only eng/spa -> none match -> Branch B.
    // Default TrueHD 7.1 is disabled/unplayable; Branch B should upgrade to the same-language AC3.
    const { resolveBestAudioStream } = setup(
        { preferDirectPlayAudio: true, enableTrueHd: 'disable' },
        {},
        { 'pref:audioLang': 'fra', 'pref:audioLangFallback1': 'deu' }
    );

    const mediaSource = {
        Id: 'ms-fallback-3',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    // Matches neither fra nor deu -> Branch B same-language upgrade picks the playable AC3.
    assert.strictEqual(best.Index, 1, 'Should fall through to the default/branch-B selection when nothing matches');
    assert.strictEqual(best.Language, 'eng', 'Branch B keeps the container default language');
});

test('C4: an explicit targetLang overrides and bypasses the global preferred/fallback chain', () => {
    // Global prefs point at deu (present) with fallback fra (present). Explicitly request eng.
    const { resolveBestAudioStream } = setup(
        { preferDirectPlayAudio: true },
        {},
        { 'pref:audioLang': 'deu', 'pref:audioLangFallback1': 'fra' }
    );

    const mediaSource = {
        Id: 'ms-fallback-4',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'deu', IsDefault: false },
            { Index: 2, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'fra', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource, 'eng');
    assert.ok(best, 'Best audio stream should be resolved');
    assert.strictEqual(best.Language, 'eng', 'Explicit target must win over the configured preferred language');
    assert.strictEqual(best.Index, 0, 'Global preferences/fallbacks must not alter an explicit override');
});

test('C4: explicit targetLang with no matching track falls through to default behavior', () => {
    const { resolveBestAudioStream } = setup(
        { preferDirectPlayAudio: true },
        {},
        { 'pref:audioLang': 'deu' }
    );

    // Media has no eng track; explicitly requesting eng should not force fra/deu fallbacks.
    const mediaSource = {
        Id: 'ms-fallback-4b',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'spa', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'deu', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource, 'eng');
    assert.ok(best, 'Best audio stream should be resolved');
    // No eng track + explicit override => Branch B default (container default spa).
    assert.strictEqual(best.Index, 0, 'Explicit miss must fall back to the container default, not global prefs');
});

test('C5: unconfigured fallback slots (none or Default) are cleanly bypassed in priority chain', () => {
    // Primary preferred is absent (fra). Slot 1 is unconfigured ('none'), Slot 2 has a match ('eng').
    // The resolver must seamlessly bypass unconfigured/none slots and advance to the next valid fallback.
    const { resolveBestAudioStream } = setup(
        { preferDirectPlayAudio: true },
        {},
        { 'pref:audioLang': 'fra', 'pref:audioLangFallback1': 'none', 'pref:audioLangFallback2': 'eng' }
    );

    const mediaSource = {
        Id: 'ms-fallback-5',
        DefaultAudioStreamIndex: 0,
        MediaStreams: [
            { Index: 0, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'spa', IsDefault: true },
            { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'eng', IsDefault: false }
        ]
    };

    const best = resolveBestAudioStream(mediaSource);
    assert.ok(best, 'Best audio stream should be resolved');
    // Slot 1 ('none') must be ignored; Slot 2 ('eng') matches track Index 1
    assert.strictEqual(best.Language, 'eng', 'Should skip unconfigured none slot and resolve next valid fallback (eng)');
    assert.strictEqual(best.Index, 1, 'Should select correct track from the active fallback slot');
});

// ============================================================================
// TrueHD Remux & DirectStream Tests
// ============================================================================

test('doesAudioTrackRequireDirectStream: webOS with DTS and TrueHD forced on plays a non-default track directly', () => {
    const { doesAudioTrackRequireDirectStream } = setup({
        enableDts: 'enable',
        enableTrueHd: 'enable'
    }, {
        dts: true,
        truehd: true,
        webosVersion: 4
    });

    const mediaSource = {
        Id: 'forced-dts-truehd-source',
        Container: 'mkv',
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'dts', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    assert.strictEqual(doesAudioTrackRequireDirectStream(mediaSource, 2, 'webos'), false, 'forced DTS track');
    assert.strictEqual(doesAudioTrackRequireDirectStream(mediaSource, 3, 'webos'), false, 'AC3 track');
});

test('doesAudioTrackRequireDirectStream: webOS with forced DTS stays DirectPlay when the default TrueHD stream is unplayable', () => {
    const { doesAudioTrackRequireDirectStream } = setup({
        enableDts: 'enable',
        enableTrueHd: 'disable'
    }, {
        dts: true,
        truehd: false,
        webosVersion: 24
    });

    const mediaSource = {
        Id: 'unplayable-default-source',
        Container: 'mkv',
        MediaStreams: [
            // Default track is unplayable TrueHD while TrueHD is disabled
            { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'dts', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    // Changed from the maintainer's remux expectation: Force DTS alone must work with a TrueHD default.
    // The DTS track is selected natively, so no remux is needed.
    assert.strictEqual(doesAudioTrackRequireDirectStream(mediaSource, 2, 'webos'), false, 'forced DTS: DirectPlay despite unplayable default');
});

test('doesAudioTrackRequireDirectStream: webOS on Auto keeps the remux for a non-default DTS or TrueHD track', () => {
    const { doesAudioTrackRequireDirectStream } = setup({
        enableDts: 'auto',
        enableTrueHd: 'auto'
    }, {
        dts: false,
        truehd: false,
        webosVersion: 24
    });

    const mediaSource = {
        Id: 'auto-dts-truehd-source',
        Container: 'mkv',
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'dts', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: false }
        ]
    };

    assert.strictEqual(doesAudioTrackRequireDirectStream(mediaSource, 2, 'webos'), true, 'DTS track');
    assert.strictEqual(doesAudioTrackRequireDirectStream(mediaSource, 3, 'webos'), true, 'TrueHD track');
});

test('isAudioTrackNativelyPlayable: webOS 7.1 TrueHD is playable only when TrueHD is forced on', () => {
    const webOS = { isTizen: false, isWebOS: true };
    const caps = { truehd: false, maxAudioChannels: 6, webosVersion: 24 };
    const track = { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true };
    const mediaSource = { Container: 'mkv', MediaStreams: [track] };

    const forced = setup({ enableTrueHd: 'enable' }, caps, {}, webOS);
    assert.strictEqual(forced.isAudioTrackNativelyPlayable(track, mediaSource, 'webos'), true, 'forced TrueHD, 7.1');

    const auto = setup({ enableTrueHd: 'auto' }, caps, {}, webOS);
    assert.strictEqual(auto.isAudioTrackNativelyPlayable(track, mediaSource, 'webos'), false, 'auto TrueHD stays off');
});

test('isAudioTrackNativelyPlayable: webOS 7.1 DTS-HD MA is playable only when DTS is forced on', () => {
    const caps = { dts: true, maxAudioChannels: 6, webosVersion: 24 };
    const track = { Index: 1, Type: 'Audio', Codec: 'dts', Channels: 8, Language: 'eng', IsDefault: true };
    const mediaSource = { Container: 'mkv', MediaStreams: [track] };

    const forced = setup({ enableDts: 'enable', enableTrueHd: 'auto' }, caps);
    assert.strictEqual(forced.isAudioTrackNativelyPlayable(track, mediaSource, 'webos'), true, 'forced DTS, 7.1');

    const auto = setup({ enableDts: 'auto', enableTrueHd: 'auto' }, caps);
    assert.strictEqual(auto.isAudioTrackNativelyPlayable(track, mediaSource, 'webos'), false, 'auto DTS stays capped at 6 channels');
});

test('doesAudioTrackRequireDirectStream: Single TrueHD track requires DirectStream remux on WebOS', () => {
    // WebOS devices do not decode TrueHD in internal web apps.
    // When a media file contains only a single TrueHD audio stream, it CANNOT DirectPlay
    // and must be remuxed (DirectStream) so the server transcodes audio while copying video.
    const { doesAudioTrackRequireDirectStream } = setup({
        enableTrueHd: 'disable'
    }, {
        truehd: false
    });

    const mediaSource = {
        Id: 'single-truehd-source',
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true }
        ]
    };

    const requiresRemux = doesAudioTrackRequireDirectStream(mediaSource, 1, 'webos');
    assert.strictEqual(requiresRemux, true, 'Single TrueHD track must require DirectStream remux on WebOS');
});

test('doesAudioTrackRequireDirectStream: AC3 track DirectPlays on webOS even when container default is unplayable TrueHD', () => {
    // On webOS, the hardware demuxer drops unplayable TrueHD tracks from video.audioTracks
    // and allows native selection of a compatible AC3 track without forcing a remux.
    // Non-webOS HTML5 backends still require DirectStream when the default is unplayable.
    const { doesAudioTrackRequireDirectStream } = setup({
        enableTrueHd: 'disable'
    }, {
        truehd: false
    });

    const mediaSource = {
        Id: 'truehd-default-with-ac3-source',
        Container: 'mkv',
        DefaultAudioStreamIndex: 2,
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    // Selecting TrueHD track (Index 1) requires remux because TrueHD cannot be decoded natively
    const requiresRemuxForTrueHd = doesAudioTrackRequireDirectStream(mediaSource, 1, 'webos');
    assert.strictEqual(requiresRemuxForTrueHd, true, 'TrueHD track must require DirectStream remux');

    // Selecting AC3 track (Index 2) on webOS DirectPlays cleanly despite unplayable TrueHD default
    const requiresRemuxForAc3WebOS = doesAudioTrackRequireDirectStream(mediaSource, 2, 'webos');
    assert.strictEqual(requiresRemuxForAc3WebOS, false, 'AC3 track must DirectPlay on webOS when container default is unplayable TrueHD');

    // Non-webOS HTML5 still remuxes past an unplayable container default
    const requiresRemuxForAc3Html5 = doesAudioTrackRequireDirectStream(mediaSource, 2, 'html5');
    assert.strictEqual(requiresRemuxForAc3Html5, true, 'AC3 track must still remux on non-webOS html5 when container default is unplayable TrueHD');
});

test('doesAudioTrackRequireDirectStream: TrueHD track requires DirectStream on Tizen when TrueHD is unsupported', () => {
    // On Tizen AVPlay, if TrueHD is not supported by the TV, playing TrueHD via DirectPlay fails.
    // The engine must signal DirectStream so audio is transcoded.
    const { doesAudioTrackRequireDirectStream } = setup({
        enableTrueHd: 'disable'
    }, {
        truehd: false
    });

    const mediaSource = {
        Id: 'tizen-truehd-source',
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const requiresRemux = doesAudioTrackRequireDirectStream(mediaSource, 1, 'avplay');
    assert.strictEqual(requiresRemux, true, 'TrueHD track on Tizen without TrueHD capability must require DirectStream');
});

test('doesAudioTrackRequireDirectStream: TrueHD track does NOT require remux on ExoPlayer or Movi when TrueHD is supported', () => {
    // Advanced media backends (ExoPlayer on Android, MoviPlayer via FFmpeg WASM) decode TrueHD natively.
    // They demux and decode multi-channel lossless audio without needing server-side remux.
    const { doesAudioTrackRequireDirectStream } = setup({
        enableTrueHd: 'auto'
    }, {
        truehd: true
    });

    const mediaSource = {
        Id: 'advanced-truehd-source',
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    const exoRemux = doesAudioTrackRequireDirectStream(mediaSource, 1, 'exoplayer');
    assert.strictEqual(exoRemux, false, 'ExoPlayer must not require remux for TrueHD when enabled');

    const moviRemux = doesAudioTrackRequireDirectStream(mediaSource, 1, 'movi');
    assert.strictEqual(moviRemux, false, 'Movi backend must not require remux for TrueHD when enabled');
});

// ────────────────────────────────────────────────────────────────────────────
// Multi-Audio Track Transcoding Detection & Active Session Isolation
// ────────────────────────────────────────────────────────────────────────────

test('isAudioTrackNativelyPlayable: Movie with TrueHD and DD/DD+ does not flag DD tracks as needing transcoding', () => {
    // ------------------------------------------------------------------------
    // Scenario 1 from Issue Report:
    // Movie has Track 1 (TrueHD 7.1), Track 2 (DD 5.1), Track 3 (DD+ 5.1),
    // and Track 4 (DD+ Atmos 5.1). TrueHD cannot direct play on webOS without
    // explicit passthrough, so the server starts transcoding Track 1 to EAC-3.
    // ------------------------------------------------------------------------
    const webOSPlatform = { isTizen: false, isWebOS: true };
    const webOSCaps = { ac3: true, eac3: true, truehd: false, dts: false, maxAudioChannels: 6 };

    const { isAudioTrackNativelyPlayable } = setup({
        enableTrueHd: 'disable',
        enableDts: 'disable',
        enableEac3: 'auto'
    }, webOSCaps, {}, webOSPlatform);

    // Media source representing an active transcoding session for Track 1 (TrueHD).
    // Jellyfin targets eac3 in the TranscodingUrl query parameter.
    const mediaSource = {
        Id: 'movie-1-truehd-transcoding',
        Container: 'mkv',
        TranscodingUrl: '/videos/item/master.m3u8?AudioStreamIndex=1&AudioCodec=eac3&TranscodeReasons=AudioCodecNotSupported',
        _transcodeStatus: { isVideoDirect: true, isAudioDirect: false },
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'eac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 4, Type: 'Audio', Codec: 'eac3', Channels: 6, Language: 'eng', IsDefault: false }
        ]
    };

    // Track 1 (TrueHD) is the active stream and is actively transcoding -> should be flagged (false)
    const isTrack1Playable = isAudioTrackNativelyPlayable(mediaSource.MediaStreams[0], mediaSource, 'webos');
    assert.strictEqual(isTrack1Playable, false, 'TrueHD track must be flagged as needing transcode');

    // Track 2 (DD / AC3) is natively supported by webOS hardware decoders.
    // Must NOT be falsely flagged because the active session transcoded Track 1 to EAC3.
    const isTrack2Playable = isAudioTrackNativelyPlayable(mediaSource.MediaStreams[1], mediaSource, 'webos');
    assert.strictEqual(isTrack2Playable, true, 'DD (AC3) track must NOT be flagged as needing transcode');

    // Track 3 (DD+ / EAC3) is natively supported
    const isTrack3Playable = isAudioTrackNativelyPlayable(mediaSource.MediaStreams[2], mediaSource, 'webos');
    assert.strictEqual(isTrack3Playable, true, 'DD+ (EAC3) track must NOT be flagged as needing transcode');

    // Track 4 (DD+ Atmos / EAC3) is natively supported
    const isTrack4Playable = isAudioTrackNativelyPlayable(mediaSource.MediaStreams[3], mediaSource, 'webos');
    assert.strictEqual(isTrack4Playable, true, 'DD+ Atmos track must NOT be flagged as needing transcode');
});

test('isAudioTrackNativelyPlayable: Movie with DTS and DD/DD+ does not flag DD tracks as needing transcoding', () => {
    // ------------------------------------------------------------------------
    // Scenario 2 from Issue Report:
    // Movie has Track 1 (DTS:X), Track 2 (DTS), Track 3 (DD+), Track 4 (DD),
    // and Track 5 (DTS-HD MA). DTS is unsupported on LG C1/C3 without AVR passthrough,
    // so Track 1 transcodes to EAC-3 in HLS.
    // ------------------------------------------------------------------------
    const webOSPlatform = { isTizen: false, isWebOS: true };
    const webOSCaps = { ac3: true, eac3: true, truehd: false, dts: false, maxAudioChannels: 6 };

    const { isAudioTrackNativelyPlayable } = setup({
        enableTrueHd: 'disable',
        enableDts: 'disable',
        enableEac3: 'auto'
    }, webOSCaps, {}, webOSPlatform);

    const mediaSource = {
        Id: 'movie-2-dts-transcoding',
        Container: 'mkv',
        TranscodingUrl: '/videos/item/master.m3u8?AudioStreamIndex=1&AudioCodec=eac3&TranscodeReasons=AudioCodecNotSupported',
        _transcodeStatus: { isVideoDirect: true, isAudioDirect: false },
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'dts', Channels: 8, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'dts', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 3, Type: 'Audio', Codec: 'eac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 4, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: false },
            { Index: 5, Type: 'Audio', Codec: 'dts', Channels: 8, Language: 'eng', IsDefault: false }
        ]
    };

    // Track 1 (DTS:X / 8ch) -> requires transcode
    assert.strictEqual(isAudioTrackNativelyPlayable(mediaSource.MediaStreams[0], mediaSource, 'webos'), false);

    // Track 2 (DTS / 6ch) -> requires transcode
    assert.strictEqual(isAudioTrackNativelyPlayable(mediaSource.MediaStreams[1], mediaSource, 'webos'), false);

    // Track 3 (DD+ / EAC3) -> natively playable
    assert.strictEqual(isAudioTrackNativelyPlayable(mediaSource.MediaStreams[2], mediaSource, 'webos'), true);

    // Track 4 (DD / AC3) -> natively playable, must not be flagged
    assert.strictEqual(isAudioTrackNativelyPlayable(mediaSource.MediaStreams[3], mediaSource, 'webos'), true);

    // Track 5 (DTS-HD MA / 8ch) -> requires transcode
    assert.strictEqual(isAudioTrackNativelyPlayable(mediaSource.MediaStreams[4], mediaSource, 'webos'), false);
});

test('isAudioTrackNativelyPlayable: Video transcode session respects HLS transport stream safe codecs', () => {
    // ------------------------------------------------------------------------
    // When video itself requires transcoding (e.g. 4K HDR downscaled to 1080p SDR),
    // playback delivery is packaged into an HLS transport stream.
    // Standard broadcast codecs (AC-3, E-AC-3, AAC, MP3) can direct stream inside HLS,
    // while codecs like TrueHD cannot be muxed into HLS and must transcode.
    // ------------------------------------------------------------------------
    const webOSPlatform = { isTizen: false, isWebOS: true };
    const webOSCaps = { ac3: true, eac3: true, truehd: true, dts: true, maxAudioChannels: 6 };

    const { isAudioTrackNativelyPlayable } = setup({
        enableTrueHd: 'enable',
        enableDts: 'enable'
    }, webOSCaps, {}, webOSPlatform);

    // Session where video is transcoding (isVideoDirect: false)
    const mediaSource = {
        Id: 'video-transcoding-session',
        Container: 'mkv',
        TranscodingUrl: '/videos/item/master.m3u8?AudioStreamIndex=1&TranscodeReasons=VideoCodecNotSupported',
        _transcodeStatus: { isVideoDirect: false, isAudioDirect: true },
        MediaStreams: [
            { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, Language: 'eng', IsDefault: true },
            { Index: 2, Type: 'Audio', Codec: 'truehd', Channels: 8, Language: 'eng', IsDefault: false }
        ]
    };

    // AC3 is in HLS_TS_SAFE_AUDIO, so audio direct streams without re-encoding
    assert.strictEqual(isAudioTrackNativelyPlayable(mediaSource.MediaStreams[0], mediaSource, 'webos'), true);

    // TrueHD cannot direct stream in an HLS transport stream, so it requires transcode
    assert.strictEqual(isAudioTrackNativelyPlayable(mediaSource.MediaStreams[1], mediaSource, 'webos'), false);
});

test('standalone FLAC music DirectPlays even when FLAC in video passthrough is disabled', () => {
    const { isAudioTrackNativelyPlayable, doesAudioTrackRequireDirectStream } = setup({
        enableFlacInVideo: false
    });

    const musicSource = {
        Id: 'music-flac',
        Container: 'flac',
        MediaStreams: [{ Index: 0, Type: 'Audio', Codec: 'flac', Channels: 2, IsDefault: true }]
    };
    const flacTrack = musicSource.MediaStreams[0];

    assert.strictEqual(
        isAudioTrackNativelyPlayable(flacTrack, musicSource, 'tizen'),
        true,
        'Standalone FLAC music must be natively playable on Tizen'
    );
    assert.strictEqual(
        doesAudioTrackRequireDirectStream(musicSource, 0, 'tizen'),
        false,
        'Standalone FLAC music must not be escalated to Remux/DirectStream'
    );

    const videoSource = {
        Id: 'video-mkv',
        Container: 'mkv',
        MediaStreams: [
            { Index: 0, Type: 'Video', Codec: 'h264' },
            { Index: 1, Type: 'Audio', Codec: 'flac', Channels: 2, IsDefault: true }
        ]
    };

    assert.strictEqual(
        isAudioTrackNativelyPlayable(videoSource.MediaStreams[1], videoSource, 'tizen'),
        false,
        'FLAC embedded in a video container must still follow enableFlacInVideo'
    );
    assert.strictEqual(
        doesAudioTrackRequireDirectStream(videoSource, 1, 'tizen'),
        true,
        'FLAC in MKV must still require server processing while enableFlacInVideo is off'
    );
});
