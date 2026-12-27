/**
 * ============================================================================
 * Litefin Tizen — Tizen Device Profile
 * ============================================================================
 * Tizen-specific capability detection and Jellyfin profile generation.
 * ============================================================================
 */

import { logger } from '../../utils/Logger.js';
import { platformInfo } from '../../utils/PlatformInfo.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { BaseProfile } from './BaseProfile.js';

const log = logger.create('TizenProfile');

let _cachedCapabilities = null;
let _cachedModelName = null;

function _getModelName() {
    if (_cachedModelName) return _cachedModelName;

    if (typeof tizen !== 'undefined' && tizen.systeminfo) {
        try {
            _cachedModelName = tizen.systeminfo.getCapability('http://tizen.org/system/model_name') || '';
        } catch (e) {
            log.warn('Could not get model name from systeminfo:', e.message);
        }
    }

    return _cachedModelName || 'Samsung TV';
}

/**
 * Detects the numeric Samsung Tizen platform version (e.g. 4.0, 7.0, 9.0).
 * Delegates to the centralized platformInfo single source of truth.
 *
 * @returns {number} Tizen version float (defaults to 4 on Tizen if version is unresolvable)
 */
export function detectTizenVersion() {
    // Leverage unified platformInfo version detection (queries systeminfo with UA fallback)
    return platformInfo.tizenVersion || 4;
}

export function getDeviceCapabilities() {
    if (_cachedCapabilities) return _cachedCapabilities;

    const tizenVersion = detectTizenVersion();
    const modelName = _getModelName();

    const MODEL_8K = ['QN990', 'QN900', 'QN800', 'QN700', 'Q950', 'Q900', 'Q800'];
    const MODEL_FHD = ['T5300', 'N5200', 'Q50A', '32LS03', 'H5000', 'F6000', 'J6200', 'J5200', 'M5500'];
    const MODEL_HD = ['N5300', 'H5000F', 'N4300', 'T4300', 'N4000', 'T4000', 'J4000'];

    const is8K = MODEL_8K.some((m) => modelName.includes(m));
    const isFHD = MODEL_FHD.some((m) => modelName.includes(m));
    const isHD = MODEL_HD.some((m) => modelName.includes(m));

    let uhd = true;
    let uhd8K = false;

    if (is8K) {
        uhd8K = true;
    } else if (isFHD || isHD) {
        uhd = false;
    }

    const hdr10 = tizenVersion >= 3 && uhd;

    let deviceId = '';
    if (typeof tizen !== 'undefined' && tizen.systeminfo) {
        try {
            deviceId = tizen.systeminfo.getCapability('http://tizen.org/system/tizenid') || '';
        } catch (e) {}
    }

    if (!deviceId) {
        deviceId = BaseProfile.getFallbackDeviceId('litefin_tizen_');
    }

    const manualRes = BaseProfile.getMaxResolution();
    if (manualRes) {
        uhd = manualRes.width >= 3840;
        uhd8K = manualRes.width >= 7680;
    }

    // Largest video the server may send (see BaseProfile.buildVideoSizeLimitProfiles).
    // A manual Max resolution always applies; in auto mode the limit follows the
    // panel class from the model name, so a 1080p model (e.g. the 32" Frame)
    // gets 4K sources scaled down instead of sent at full size.
    const maxVideoSize =
        manualRes ||
        (uhd8K ? { width: 7680, height: 4320 } : uhd ? { width: 3840, height: 2160 } : { width: 1920, height: 1080 });

    const video = document.createElement('video');
    const browserMpeg2video =
        video.canPlayType('video/mp4; codecs="mp2v.20.2"') !== '' ||
        video.canPlayType('video/mpeg') !== '' ||
        video.canPlayType('video/mp2t; codecs="mp2v.20.2"') !== '';
    const browserMpegts = video.canPlayType('video/mp2t') !== '';
    const browserMp2 = false; // HTML5 browsers do not support MP2 in media streams natively (probes are unreliable)

    _cachedCapabilities = {
        modelName,
        deviceId,
        tizenVersion,
        screenWidth: uhd8K ? 7680 : uhd ? 3840 : 1920,
        screenHeight: uhd8K ? 4320 : uhd ? 2160 : 1080,
        uhd,
        uhd8K,
        maxVideoWidth: maxVideoSize.width,
        maxVideoHeight: maxVideoSize.height,
        hdr10,
        hdr10Plus: hdr10 && tizenVersion >= 5,
        hlg: hdr10 && tizenVersion >= 3,
        dolbyVision: false, // Tizen generally does not support Dolby Vision natively
        hevc: true, // Supported since Tizen 2.3 (2015)
        av1: tizenVersion >= 5.5, // Introduced in Tizen 5.5 (2020)
        vp9: tizenVersion >= 2.3, // Supported since Tizen 2.3 (2015)
        vp8: true,
        ac3: true,
        eac3: (() => {
            const setting = PlayerSettings.get('enableEac3');
            return setting === 'enable' ? true : setting === 'disable' ? false : true; // default true for Tizen
        })(),
        dts: tizenVersion < 4, // Samsung dropped DTS in Tizen 4.0 (2018)
        wma: tizenVersion < 9.0, // Samsung dropped WMA in Tizen 9.0 (2025)
        vc1: tizenVersion < 9.0, // Samsung dropped VC-1 in Tizen 9.0 (2025)
        rv: tizenVersion < 10.0, // Samsung dropped RealVideo in Tizen 10.0 (2026)
        opus: tizenVersion >= 4.0, // Introduced in Tizen 4.0 (2018)
        ac4: tizenVersion >= 4.0, // Introduced in Tizen 4.0 (2018)
        mpegh: tizenVersion >= 4.0, // Introduced in Tizen 4.0 (2018)
        truehd: false,
        browserMpeg2video,
        browserMpegts,
        browserMp2,
        maxAudioChannels: uhd8K ? 8 : 6
    };

    // Only log capabilities at info level if running on an actual Tizen device
    if (platformInfo.isTizen) {
        log.info('Tizen capabilities:', JSON.stringify(_cachedCapabilities, null, 2));
    } else {
        log.debug('Tizen capabilities (mock/fallback):', JSON.stringify(_cachedCapabilities, null, 2));
    }

    return _cachedCapabilities;
}

export function clearCapabilitiesCache() {
    _cachedCapabilities = null;
    _cachedModelName = null;
}

function _buildMinimalProfile(caps) {
    // -------------------------------------------------------------------------
    // Transcode Channel Limit Resolution
    // -------------------------------------------------------------------------
    // Priority: user transcode max channels -> user direct play channels -> caps
    // -------------------------------------------------------------------------
    const userTransChannels = PlayerSettings.get('transcodeMaxAudioChannels');
    const userChannels = PlayerSettings.get('allowedAudioChannels');
    const transChannels =
        userTransChannels && userTransChannels > 0
            ? userTransChannels
            : userChannels && userChannels > 0
              ? userChannels
              : caps.maxAudioChannels;

    return {
        Name: 'Litefin Tizen (Forced Transcode)',
        MaxStreamingBitrate: PlayerSettings.get('maxBitrateInternet') || 40000000,
        MaxStaticBitrate: 40000000,
        MusicStreamingTranscodingBitrate: 384000,
        DirectPlayProfiles: [],
        DirectStreamProfiles: [],
        TranscodingProfiles: [
            {
                Container: 'ts',
                Type: 'Video',
                AudioCodec: 'aac',
                VideoCodec: 'h264',
                Context: 'Streaming',
                Protocol: 'hls',
                // Integer fields — Jellyfin TranscodingProfileDto schema is strict
                // (MaxAudioChannels, MinSegments, SegmentLength must be numbers, not strings)
                MaxAudioChannels: transChannels,
                MinSegments: 1,
                SegmentLength: PlayerSettings.get('tizenSegmentLength') || 3,
                BreakOnNonKeyFrames: true
            },
            {
                Container: 'mp3',
                Type: 'Audio',
                AudioCodec: 'mp3',
                Context: 'Streaming',
                Protocol: 'http'
            }
        ],
        // The size limit still applies: Force Transcode is what users pick when a
        // 4K transcode fails on a 1080p panel
        CodecProfiles: BaseProfile.buildVideoSizeLimitProfiles(caps),
        SubtitleProfiles: BaseProfile.getSubtitleProfiles(),
        ResponseProfiles: []
    };
}

export function buildJellyfinProfile(options = {}) {
    const manualBitrateOverride = typeof options === 'number' ? options : options.manualBitrate;
    const playbackMode = typeof options === 'object' ? options.playbackMode || 'auto' : 'auto';
    const isHtml5 = typeof options === 'object' && options.backend === 'html5';

    const caps = getDeviceCapabilities();

    const supportsMpeg2Video = isHtml5 ? caps.browserMpeg2video : true;
    const supportsMpegts = isHtml5 ? caps.browserMpegts : true;
    const mp2Setting = PlayerSettings.get('enableMp2') || 'auto';
    const supportsMp2 =
        mp2Setting === 'enable' ? true : mp2Setting === 'disable' ? false : isHtml5 ? caps.browserMp2 : true;

    const hevcSetting = PlayerSettings.get('enableHEVC');
    const enableHEVC = hevcSetting === 'enable' ? true : hevcSetting === 'disable' ? false : caps.hevc;

    const av1Setting = PlayerSettings.get('enableAV1');
    const enableAV1 = av1Setting === 'enable' ? true : av1Setting === 'disable' ? false : caps.av1;

    const vp9Setting = PlayerSettings.get('enableVP9');
    const enableVP9 = vp9Setting === 'enable' ? true : vp9Setting === 'disable' ? false : caps.vp9;

    // Hybrid HDR: Default to hardware capability unless the user explicitly flipped the setting
    const hdrSetting = PlayerSettings.get('enableHDR');
    const enableHDR = hdrSetting === 'enable' ? true : hdrSetting === 'disable' ? false : !!caps.hdr10;

    const dtsSetting = PlayerSettings.get('enableDts');
    const enableDts = dtsSetting === 'enable' ? true : dtsSetting === 'disable' ? false : caps.dts;

    const trueHdSetting = PlayerSettings.get('enableTrueHd');
    const enableTrueHd = trueHdSetting === 'enable' ? true : trueHdSetting === 'disable' ? false : caps.truehd;

    if (PlayerSettings.get('forceTranscode') || playbackMode === 'transcode') {
        return _buildMinimalProfile(caps);
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Bitrate cap: only apply the manual setting when the server is actually
    // in a position to respect it (i.e. not in a forced DirectPlay/remux session
    // where the bitrate is dictated by the source file, not our preference).
    // Also include the two partial-transcode modes here since they still route
    // through the regular HLS/transcode pipeline where bitrate limits apply.
    // ──────────────────────────────────────────────────────────────────────────
    let maxBitrate = 120000000;
    if (playbackMode !== 'directPlay' && playbackMode !== 'transcode' && playbackMode !== 'remux') {
        maxBitrate =
            manualBitrateOverride ||
            PlayerSettings.get('maxBitrateInternet') ||
            (caps.uhd8K ? 120000000 : caps.uhd ? 120000000 : 40000000);
    }

    // Resolve user's maximum audio channels setting (-1 = all/auto hardware capability)
    const userMaxChannels = PlayerSettings.get('allowedAudioChannels');
    // When DTS or TrueHD passthrough is enabled, TV/eARC soundbar setups support full 7.1 (8-channel)
    // audio bitstreams. Defaulting to 6 channels causes Jellyfin server's CodecProfiles condition
    // (AudioChannels <= 6) to reject DirectPlay for 7.1 tracks with AudioChannelsNotSupported,
    // forcing unnecessary server transcoding to a 5.1 AC3 compatibility track.
    const defaultMaxChannels = enableDts || enableTrueHd ? 8 : caps.maxAudioChannels;
    const maxAudioChannels = userMaxChannels && userMaxChannels > 0 ? userMaxChannels : defaultMaxChannels;

    // ProfileCondition.Value is always a string in Jellyfin's schema, so we keep
    // a separate string-form for use inside CodecProfile condition objects.
    const maxAudioChannelsStr = String(maxAudioChannels);

    // enableFlacInVideo: when false (default), FLAC is NOT included in the video
    // DirectPlay audio codec list. This forces Jellyfin to transcode FLAC tracks
    // in video containers to AC3, which AVPlay buffers correctly and without the
    // ~2s A/V sync drift that FLAC+video container demuxing causes on Tizen hardware.
    //
    // IMPORTANT: Music (audio-only) files are always kept as-is — the musicAudioCodecString
    // always contains FLAC so .flac containers DirectPlay regardless of this setting.
    const enableFlacInVideo = PlayerSettings.get('enableFlacInVideo');

    // enablePcmInVideo: when false (default), uncompressed PCM audio is excluded from
    // video DirectPlay profiles. AVPlay natively fails or mutes on raw PCM tracks inside
    // video containers, so Jellyfin must transcode them to AAC/AC3.
    const enablePcmInVideo = PlayerSettings.get('enablePcmInVideo');

    // Base codec list shared by all audio contexts.
    // Place EAC3 and AC3 first so they are preferred over AAC in DirectPlay lists.
    const baseAudioCodecs = [];
    if (caps.eac3) baseAudioCodecs.push('eac3');
    if (caps.ac3) baseAudioCodecs.push('ac3');
    baseAudioCodecs.push('aac', 'mp3');
    if (supportsMp2) baseAudioCodecs.push('mp2', 'mp1l2');
    baseAudioCodecs.push('vorbis');

    // =========================================================================
    // AAC-LATM Broadcast Codec Gating
    // =========================================================================
    // The native Samsung AVPlay player engine (when running on actual TV hardware
    // via Tizen API) is capable of decoding in-band LATM broadcast streams.
    // However, the standard Tizen HTML5 browser engine lacks this capability, and
    // attempting to direct-play LATM streams inside the browser sandbox causes HLS stalls.
    // Therefore, we only declare support when native AVPlay (!isHtml5) is used.
    if (!isHtml5) {
        baseAudioCodecs.push('aac_latm');
    }
    if (caps.opus) baseAudioCodecs.push('opus');
    if (caps.ac4) baseAudioCodecs.push('ac4');
    if (caps.mpegh) baseAudioCodecs.push('mpegh');
    if (caps.wma) baseAudioCodecs.push('wma');
    if (enableDts) baseAudioCodecs.push('dts', 'dca', 'dtshd', 'dts-hd', 'dts-ma', 'dts-x');
    if (enableTrueHd) baseAudioCodecs.push('truehd');

    // Raw uncompressed PCM codecs
    const pcmAudioCodecs = ['pcm', 'wav', 'pcm_s16le', 'pcm_s24le'];

    // Video audio: conditionally includes FLAC and PCM based on settings
    const videoAudioCodecs = [...baseAudioCodecs];
    if (enableFlacInVideo) {
        videoAudioCodecs.unshift('flac');
    }
    if (enablePcmInVideo) {
        videoAudioCodecs.push(...pcmAudioCodecs);
    }

    const videoAudioCodecString = videoAudioCodecs.join(',');

    // Music audio: FLAC, APE, AIFF, and MIDI always included — audio-only containers have no sync issue.
    // PCM and WAV are always natively supported in standalone audio containers.
    // Exclude 'opus' because Samsung TVs do not support playing standalone Opus audio files (only inside video containers).
    const musicAudioCodecString = ['flac', 'ape', 'aiff', 'midi', ...pcmAudioCodecs, ...baseAudioCodecs]
        .filter((codec) => codec !== 'opus')
        .join(',');

    // Removed legacy alias audioCodecString to fix lint warning

    const generalVideoCodecs = ['h264'];
    if (supportsMpeg2Video) generalVideoCodecs.push('mpeg2video');
    if (caps.vc1) generalVideoCodecs.push('vc1');
    if (caps.rv) generalVideoCodecs.push('realvideo');
    // Ensure both 'hevc' and 'h265' aliases are advertised to match all server probe representations
    if (enableHEVC) generalVideoCodecs.push('hevc', 'h265');
    if (enableVP9) generalVideoCodecs.push('vp9');
    if (caps.vp8) generalVideoCodecs.push('vp8');
    if (enableAV1) generalVideoCodecs.push('av1');

    const mkvVideoCodecs = [...generalVideoCodecs, 'msmpeg4v2'];

    const webmVideoCodecs = [];
    if (caps.vp8) webmVideoCodecs.push('vp8');
    if (enableVP9) webmVideoCodecs.push('vp9');
    if (enableAV1) webmVideoCodecs.push('av1');

    const tsVideoCodecs = ['h264'];
    if (supportsMpeg2Video) tsVideoCodecs.push('mpeg2video');
    if (caps.vc1) tsVideoCodecs.push('vc1');
    if (enableHEVC) tsVideoCodecs.push('hevc', 'h265');
    if (enableAV1) tsVideoCodecs.push('av1');

    const m2tsVideoCodecs = ['h264'];
    if (supportsMpeg2Video) m2tsVideoCodecs.push('mpeg2video');
    if (caps.vc1) m2tsVideoCodecs.push('vc1');
    // M2TS containers for 4K UHD and broadcast transport streams support HEVC natively
    if (enableHEVC) m2tsVideoCodecs.push('hevc', 'h265');

    const directPlayProfiles = [];

    // Exclude DirectPlay profiles for any mode that forces server-side processing.
    // transcodeVideo / transcodeAudio both need a remux or transcode path from
    // the server, so they must not advertise DirectPlay capability either.
    if (
        playbackMode !== 'transcode' &&
        playbackMode !== 'remux' &&
        playbackMode !== 'transcodeVideo' &&
        playbackMode !== 'transcodeAudio'
    ) {
        // Standard Web formats (MP4, MKV, WebM)
        // Video DirectPlay: audioCodec string excludes FLAC by default (see enableFlacInVideo)
        directPlayProfiles.push({
            Container: 'mp4,m4v,mov',
            Type: 'Video',
            VideoCodec: generalVideoCodecs.join(','),
            AudioCodec: videoAudioCodecString
        });

        directPlayProfiles.push({
            Container: 'mkv',
            Type: 'Video',
            VideoCodec: mkvVideoCodecs.join(','),
            AudioCodec: videoAudioCodecString
        });

        if (webmVideoCodecs.length > 0) {
            directPlayProfiles.push({
                Container: 'webm',
                Type: 'Video',
                VideoCodec: webmVideoCodecs.join(','),
                AudioCodec: 'vorbis,opus'
            });
        }

        // Add HLS as a DirectPlay profile to encourage the server to Direct Stream (Remux)
        // for HLS sources, which is much more reliable on HTML5 players.
        directPlayProfiles.push({
            Container: 'hls',
            Type: 'Video',
            VideoCodec: generalVideoCodecs.join(','),
            AudioCodec: videoAudioCodecString
        });

        if (supportsMpegts) {
            directPlayProfiles.push({
                Container: 'ts,mpegts',
                Type: 'Video',
                VideoCodec: tsVideoCodecs.join(','),
                AudioCodec: videoAudioCodecString
            });
        }

        // AVPlay handles many legacy containers natively
        if (!isHtml5) {
            if (caps.vc1) {
                directPlayProfiles.push({
                    Container: 'asf',
                    Type: 'Video',
                    AudioCodec: videoAudioCodecString
                });
            }
            directPlayProfiles.push({
                Container: 'm2ts',
                Type: 'Video',
                VideoCodec: m2tsVideoCodecs.join(','),
                AudioCodec: videoAudioCodecString
            });
            directPlayProfiles.push({
                Container: 'avi',
                Type: 'Video',
                VideoCodec: [
                    'h264',
                    enableHEVC ? 'hevc' : '',
                    'mpeg2video',
                    caps.vc1 ? 'vc1' : '',
                    caps.rv ? 'realvideo' : ''
                ]
                    .filter(Boolean)
                    .join(','),
                AudioCodec: videoAudioCodecString
            });
            if (caps.vc1) {
                directPlayProfiles.push({
                    Container: 'wmv,asf',
                    Type: 'Video',
                    AudioCodec: videoAudioCodecString
                });
            }
            if (caps.rv) {
                directPlayProfiles.push({
                    Container: 'rmvb',
                    Type: 'Video',
                    VideoCodec: 'realvideo',
                    AudioCodec: videoAudioCodecString
                });
            }
            directPlayProfiles.push({
                Container: 'mpg,mpeg,flv,3gp,vob,vro',
                Type: 'Video',
                AudioCodec: videoAudioCodecString
            });
        }

        // Music/audio-only files: FLAC always allowed regardless of enableFlacInVideo.
        // Audio-only containers don't have the video-sync drift issue.
        // Exclude 'opus' and 'webma' because Samsung TVs do not support playing standalone Opus audio files.
        const musicContainers = [
            'mp3',
            'flac',
            'aac',
            'm4a',
            'm4b',
            'ogg',
            'wav',
            'mpa',
            'mid',
            'midi',
            'ape',
            'aif',
            'aiff'
        ];
        if (caps.wma) musicContainers.push('wma');
        directPlayProfiles.push({
            Container: musicContainers.join(','),
            Type: 'Audio',
            AudioCodec: musicAudioCodecString
        });
    }

    // =========================================================================
    // HLS Transcode Audio Configuration
    //
    // The user can choose their preferred transcode target codec via
    // PlayerSettings.get('transcodeAudioCodec'). This allows choosing EAC3
    // (better quality, Dolby Digital Plus) vs AC3 (wider legacy compatibility).
    // EAC3 is the default. AAC is the safe last-resort for problem hardware.
    // Transcode Maximum Audio Channels:
    // When the user specifies an explicit transcode channel cap (e.g. 2 for
    // stereo downmixing or 6 for 5.1), we instruct Jellyfin to encode the audio
    // stream to this channel count. If set to -1 (auto), it inherits from the
    // Direct Play maxAudioChannels configuration.
    // -------------------------------------------------------------------------
    const transAudioCodecsArr = [];
    const userTransChannels = PlayerSettings.get('transcodeMaxAudioChannels');
    const transMaxAudioChannels = userTransChannels && userTransChannels > 0 ? userTransChannels : maxAudioChannels;

    const preferredTranscodeCodec = PlayerSettings.get('transcodeAudioCodec') || 'auto';

    // =========================================================================
    // Transcode Target Codec Resolution
    // =========================================================================
    // Jellyfin server's StreamBuilder evaluates TranscodingProfiles using a
    // priority-based search. When higher-ranking codecs (e.g. EAC3) are present
    // in TranscodingProfiles alongside AAC, the server will select EAC3 whenever
    // the source audio has EAC3 or exceeds AAC's channel conditions in CodecProfiles.
    //
    // Therefore, when the user explicitly requests 'prefer_aac' or 'prefer_ac3',
    // conflicting higher-priority codecs must NOT be advertised in TranscodingProfiles.
    // =========================================================================
    // =========================================================================
    // EAC3 Support & Force Overrides
    // =========================================================================
    // Samsung TVs below Tizen 6 (Tizen 2.4 - 5.5) fail to decode EAC3 within HLS/TS
    // streams on native AVPlay, resulting in silent playback (no audio).
    // The HTML5 backend handles it fine, and Tizen 6+ AVPlay decodes it natively.
    // Therefore, EAC3 is excluded from HLS transcoding/remuxing on Tizen < 6 by default,
    // allowing the server to safely transcode to AC3.
    //
    // If the user explicitly forces EAC3 on (via enableEac3 === 'enable' or
    // transcodeAudioCodec === 'force_eac3'), we honor the override even on Tizen < 6.
    // =========================================================================
    const eac3Setting = PlayerSettings.get('enableEac3');
    const forceEac3 = eac3Setting === 'enable' || preferredTranscodeCodec === 'force_eac3';
    const disableEac3 = eac3Setting === 'disable';
    const allowEac3 = caps.eac3 && !disableEac3 && (isHtml5 || caps.tizenVersion >= 6 || forceEac3);

    if (preferredTranscodeCodec === 'auto') {
        // Auto (Prefer E-AC3 on Tizen 6+ or HTML5):
        // EAC3 in HLS/TS produces no audio on Tizen < 6 AVPlay (silent playback).
        // Only include eac3 if allowed (Tizen 6+, HTML5, or explicitly forced by user).
        if (allowEac3) transAudioCodecsArr.push('eac3');
        if (caps.ac3) transAudioCodecsArr.push('ac3');
        if (supportsMp2) transAudioCodecsArr.push('mp2');
        transAudioCodecsArr.push('aac', 'mp3');
    } else if (preferredTranscodeCodec === 'prefer_ac3') {
        // Prefer AC3 (with AAC fallback): Target AC3 first; fall back to AAC/MP3 if needed.
        // EAC3 is strictly excluded so the server never upgrades to E-AC3 on multichannel sources.
        if (caps.ac3) transAudioCodecsArr.push('ac3');
        transAudioCodecsArr.push('aac', 'mp3');
        if (supportsMp2) transAudioCodecsArr.push('mp2');
    } else if (preferredTranscodeCodec === 'prefer_aac') {
        // Prefer AAC: Target AAC first; fall back to MP3/MP2 if needed.
        // EAC3 and AC3 are strictly excluded so the server honors the user's AAC preference.
        transAudioCodecsArr.push('aac', 'mp3');
        if (supportsMp2) transAudioCodecsArr.push('mp2');
    } else if (preferredTranscodeCodec === 'force_eac3') {
        // Force/Only E-AC3
        transAudioCodecsArr.push('eac3');
    } else if (preferredTranscodeCodec === 'force_ac3') {
        // Force/Only AC3
        transAudioCodecsArr.push('ac3');
    } else if (preferredTranscodeCodec === 'force_aac') {
        // Force/Only AAC
        transAudioCodecsArr.push('aac');
    } else if (preferredTranscodeCodec === 'force_mp3') {
        // Force/Only MP3
        transAudioCodecsArr.push('mp3');
    } else {
        // Universal fallback
        transAudioCodecsArr.push('aac');
    }

    // NOTE: DTS and TrueHD are deliberately NOT added to transAudioCodecsArr.
    // HLS segments cannot carry TrueHD or DTS over AVPlay, and ffmpeg cannot encode to them.
    // Passthrough for TrueHD and DTS is handled exclusively via DirectPlay (baseAudioCodecs).

    const directAudioCodecsArr = [];
    if (caps.eac3) directAudioCodecsArr.push('eac3');
    if (caps.ac3) directAudioCodecsArr.push('ac3');
    directAudioCodecsArr.push('aac', 'mp3');
    if (enableDts) directAudioCodecsArr.push('dts', 'dca', 'dtshd', 'dts-hd', 'dts-ma', 'dts-x');
    // truehd intentionally excluded — it cannot be remuxed into MP4 (DirectStream
    // container), so listing it here makes the server fall back to full transcode.
    // HDMI passthrough for TrueHD is still handled via DirectPlay (baseAudioCodecs).
    let directAudioCodecs = directAudioCodecsArr.join(',');

    // -------------------------------------------------------------------------
    // fMP4 HLS preference resolution
    // -------------------------------------------------------------------------
    // enableFmp4HlsContainer = master toggle (default on).
    // forceFmp4HlsContainer  = bypass the tizenVersion >= 6 hardware gate and
    //                          promote fMP4 to the PRIMARY HLS transcode.
    const enableFmp4Hls = PlayerSettings.get('enableFmp4HlsContainer');
    const forceFmp4Hls = enableFmp4Hls && PlayerSettings.get('forceFmp4HlsContainer');

    // Hardware version gate: Tizen < 6 cannot reliably parse fMP4 HLS segments
    // through AVPlay (fires PLAYER_ERROR_NOT_SUPPORTED_FORMAT on some 5.x builds).
    // The force flag lets the user override this when they know their TV is safe.
    const supportsFmp4Hls = enableFmp4Hls && (forceFmp4Hls || caps.tizenVersion >= 6);

    // When fMP4 is forced, it becomes the PRIMARY HLS container (replaces TS as
    // the first entry the Jellyfin server picks from the TranscodingProfiles list).
    const primaryHlsContainer = forceFmp4Hls ? 'mp4' : 'ts';

    // =========================================================================
    // Transcode codec selection
    //
    // transVideoCodecs — video codecs Jellyfin is ALLOWED to copy (no re-encode)
    // into the HLS output segments. We maintain TWO separate lists because the
    // container determines what codecs are muxable:
    //
    //   MPEG-TS (tsCompatibleVideoCodecs):
    //     Supports H264, HEVC, MPEG-2 Video, VC1 — but NOT AV1 or VP9.
    //     When an AV1/VP9 source has incompatible audio (e.g. DTS-HD MA), the
    //     MPEG-TS profile can't copy the video — it must re-encode to H264.
    //
    //   fMP4/MP4 (fmp4TransVideoCodecs):
    //     The MP4 container CAN carry AV1 and VP9 natively. By adding them here,
    //     we tell Jellyfin: "use the fMP4 HLS profile to copy AV1/VP9 video while
    //     only transcoding the audio (DTS→AC3)." This turns a full re-encode into
    //     a fast, lightweight audio-only transcode — exactly what DirectStream is.
    //
    // directVideoCodecs is used in DirectStreamProfiles (progressive HTTP remux).
    // =========================================================================
    const tsCompatibleVideoCodecs = ['h264', 'vc1', 'mpeg2video'];
    // =========================================================================
    // MPEG-TS HEVC Compatibility
    // =========================================================================
    // Allow HEVC in MPEG-TS HLS whenever the device supports HEVC (aligns with official jellyfin-web).
    // All Samsung Smart TVs with HEVC hardware decoding (Tizen 2.4/3.0/4.0/5.0+) natively demux
    // and decode HEVC streams carried over HLS MPEG-TS segments (stream_type 0x24).
    // =========================================================================
    if (enableHEVC) tsCompatibleVideoCodecs.push('hevc', 'h265');

    // TS-compatible list (AV1/VP9 intentionally excluded — not muxable into MPEG-TS)
    let transVideoCodecs = tsCompatibleVideoCodecs.join(',');

    // fMP4-compatible list — built from scratch, NOT by spreading tsCompatibleVideoCodecs.
    //
    // The ISO Base Media File Format (MP4/fMP4) only supports a specific set of modern
    // codecs via standardised codec boxes (avc1, hvc1, av01, vp09). Crucially:
    //
    //   mpeg2video → NOT supported in MP4. No standard codec box exists for it.
    //               It belongs only in MPEG-TS. Including it here causes the server
    //               to re-encode it anyway (server-side container compat check wins).
    //
    //   vc1 → similarly TS-only in practice; MP4 carrying vc1 is non-standard.
    //
    // So we explicitly list only H264 and HEVC (always fMP4-safe), plus AV1/VP9
    // when enabled. mpeg2video/vc1 fall back to the TS HLS profile instead.
    const fmp4CompatibleVideoCodecs = ['h264'];
    if (enableHEVC) fmp4CompatibleVideoCodecs.push('hevc', 'h265');
    if (enableAV1) fmp4CompatibleVideoCodecs.push('av1');
    if (enableVP9) fmp4CompatibleVideoCodecs.push('vp9');
    const fmp4TransVideoCodecs = fmp4CompatibleVideoCodecs.join(',');

    let directVideoCodecs = enableHEVC ? 'h264,hevc,h265' : 'h264';

    if (playbackMode === 'remux') {
        // ──────────────────────────────────────────────────────────────────────
        // Change Container / Remux:
        //   Video → copy verbatim (all supported codecs are allowed through)
        //   Audio → copy if supported, transcode to preferred target if not
        // ──────────────────────────────────────────────────────────────────────
        directAudioCodecs = videoAudioCodecString;

        const allVideo = new Set([...generalVideoCodecs, ...mkvVideoCodecs, ...tsVideoCodecs]);
        transVideoCodecs = Array.from(allVideo).join(',');
        directVideoCodecs = transVideoCodecs;

        // =====================================================================
        // EAC3 Stream-Copy Preservation during Remux
        // =====================================================================
        // In remux mode (e.g. recovering from a DirectPlay seek failure or container change),
        // FFmpeg is in stream-copy mode. On Tizen 6+ (or HTML5), AVPlay can decode EAC3
        // inside HLS, so we advertise eac3 in TranscodingProfiles to allow lossless
        // stream-copy (-c:a copy).
        //
        // On Tizen < 6, AVPlay produces silent playback with EAC3 in HLS/TS. Therefore,
        // EAC3 is strictly excluded below Tizen 6 by default, allowing the server to
        // safely transcode the audio to AC3.
        // However, if the user explicitly forced EAC3 via 'enableEac3' or 'force_eac3',
        // we honor the override and allow EAC3 through anyway.
        // =====================================================================
        const userStrictTranscode =
            preferredTranscodeCodec === 'prefer_ac3' ||
            preferredTranscodeCodec === 'prefer_aac' ||
            preferredTranscodeCodec === 'force_ac3' ||
            preferredTranscodeCodec === 'force_aac' ||
            preferredTranscodeCodec === 'force_mp3';
        if (allowEac3 && !userStrictTranscode && !transAudioCodecsArr.includes('eac3')) {
            transAudioCodecsArr.unshift('eac3');
        }
    } else if (playbackMode === 'transcodeAudio') {
        // ──────────────────────────────────────────────────────────────────────
        // Transcode Audio Only:
        //   Video → copy verbatim (same as remux — all codecs allowed through)
        //   Audio → always re-encoded to the preferred transcode target codec
        //
        // This is identical to remux for the profile side; the server will copy
        // video and transcode only the audio stream when needed.
        // ──────────────────────────────────────────────────────────────────────
        directAudioCodecs = videoAudioCodecString;

        const allVideo = new Set([...generalVideoCodecs, ...mkvVideoCodecs, ...tsVideoCodecs]);
        transVideoCodecs = Array.from(allVideo).join(',');
        directVideoCodecs = transVideoCodecs;
    } else if (playbackMode === 'transcodeVideo') {
        // ──────────────────────────────────────────────────────────────────────
        // Transcode Video Only:
        //   Video → always re-encoded to H264 (safe universal codec)
        //   Audio → copy verbatim (all supported audio codecs are declared so
        //           the server can pass the original audio through untouched)
        //
        // We achieve this by placing all audio codecs in directAudioCodecs
        // (so the server considers audio as "compatible" and copies it)
        // while restricting transVideoCodecs to only 'h264' (forcing video
        // to always be re-encoded, never just copied).
        // ──────────────────────────────────────────────────────────────────────
        directAudioCodecs = videoAudioCodecString;
        transVideoCodecs = 'h264'; // Only h264 target — server must re-encode video
        directVideoCodecs = 'h264';
    }

    const transcodingProfiles = [];

    // -------------------------------------------------------------------------
    // Direct Stream / Remux Video Detection
    // -------------------------------------------------------------------------
    // When video is passed through without re-encoding (remux or audio-only transcode),
    // FFmpeg is in stream-copy mode (-c:v copy) and CANNOT cut segments on arbitrary
    // non-keyframes. If the client forces a short SegmentLength (e.g. 2s or 6s), the server
    // generates an HLS playlist declaring fixed durations while FFmpeg produces GOP-aligned
    // segments. This mismatch causes buffer holes, continuous bufferSeekOverHole events,
    // and severe audio/video desynchronization.
    // By leaving SegmentLength undefined during remux/copy, Jellyfin server
    // dynamically falls back to its adaptive keyframe-aligned cuts.
    // -------------------------------------------------------------------------
    const isVideoDirectStream = playbackMode === 'remux' || playbackMode === 'transcodeAudio';
    const effectiveSegmentLength = isVideoDirectStream
        ? undefined
        : isHtml5
          ? PlayerSettings.get('html5SegmentLength') || 2
          : PlayerSettings.get('tizenSegmentLength') || 6;

    const transAudioProfileCodecs = BaseProfile.getTranscodeAudioCodecs(transAudioCodecsArr);

    // 1. Primary HLS video transcoding profile (one for each codec in transAudioCodecsArr)
    for (const audioCodec of transAudioProfileCodecs) {
        transcodingProfiles.push({
            /*
             * Primary HLS video transcoding profile.
             *
             * Container selection:
             *   forceFmp4Hls — use fMP4 (mp4) as the primary container. This unlocks
             *     AV1/VP9 copy-stream remuxing over HLS on Tizen devices where fMP4
             *     is known-good but the tizenVersion >= 6 gate would normally block it.
             *     When forced, we use fmp4TransVideoCodecs which includes AV1/VP9.
             *   default (no force) — use MPEG-TS, which is the only AVPlay-safe
             *     container on Tizen 5.x and below. TS cannot carry AV1/VP9.
             */
            Container: primaryHlsContainer,
            Type: 'Video',
            AudioCodec: audioCodec,
            // When forceFmp4Hls is active the primary container is MP4, so we use
            // fmp4TransVideoCodecs (includes AV1/VP9). Otherwise it's MPEG-TS, which
            // cannot carry AV1/VP9, so we use the TS-restricted transVideoCodecs.
            VideoCodec: forceFmp4Hls ? fmp4TransVideoCodecs : transVideoCodecs,
            Context: 'Streaming',
            Protocol: 'hls',
            // Tizen 5.x: capped at 2 channels (stereo AAC only); Tizen 6+: full surround (AC3/EAC3)
            // Integer fields — Jellyfin TranscodingProfileDto schema is strict
            MaxAudioChannels: transMaxAudioChannels,
            // Use 1 segment minimum on HTML5 to accelerate playback startup and reduce initial stall risk
            MinSegments: isHtml5 ? 1 : 2,
            // SegmentLength must be undefined when stream-copying video to avoid GOP/manifest drift
            SegmentLength: effectiveSegmentLength,
            // BreakOnNonKeyFrames MUST be true for HTML5/HLS.js (matching official jellyfin-web).
            // Setting it to false causes Jellyfin server to append -noaccurate_seek and omit
            // -copypriorss:a:0 0 in FFmpeg, which breaks audio/video synchronization.
            // On native AVPlay, keep false to ensure strict hardware GOP compliance.
            BreakOnNonKeyFrames: isHtml5 ? true : false,
            // VBR AAC in MPEG-TS uses LATM framing (stream type 0x11 in the PMT).
            // Tizen 5.0 AVPlay's HLS parser expects standard ADTS framing (0x0F) and
            // immediately fires PLAYER_ERROR_NOT_SUPPORTED_FORMAT when it sees LATM in the PMT.
            // Setting this to false forces CBR AAC with ADTS framing on AVPlay.
            // HTML5/MSE players handle LATM fine, so keep VBR enabled there.
            EnableAudioVbrEncoding: isHtml5 ? !PlayerSettings.get('disableVbrAudio') : false
        });
    }

    // 2. Pure Audio transcoding profiles
    transcodingProfiles.push(
        {
            Container: 'aac',
            Type: 'Audio',
            AudioCodec: 'aac',
            Context: 'Streaming',
            Protocol: 'hls',
            MaxAudioChannels: maxAudioChannels,
            MinSegments: 1
        },
        {
            Container: 'mp3',
            Type: 'Audio',
            AudioCodec: 'mp3',
            Context: 'Streaming',
            Protocol: 'http'
        }
    );

    // =========================================================================
    // HLS Streaming Enforcement (Transcoding & DirectStream Remuxing)
    // =========================================================================
    // Progressive HTTP video transcoding profiles (Protocol: 'http') are strictly
    // omitted from TranscodingProfiles for video streaming on Samsung Tizen.
    //
    // Technical Rationale & Hardware Failure Modes:
    //   1. Tizen AVPlay native hardware decoder does not support random seeking
    //      across open-ended/fragmented progressive HTTP transcode streams.
    //      Calling seekTo() causes AVPlay to immediately fail with
    //      InvalidStateError: PLAYER_ERROR_INVALID_STATE.
    //
    //   2. FFmpeg input seeking (-ss before -i) with video stream-copy produces
    //      an unavoidable A/V presentation timestamp desync on progressive MP4 output:
    //      the copied video stream must begin at the nearest preceding keyframe (GOP start),
    //      while the newly encoded audio stream begins at the exact requested offset.
    //      When resuming, this creates an audible audio delay equal to the distance
    //      between the keyframe and the resume timestamp.
    //
    //   3. In TranscodingProfiles, advertising progressive MP4 caused Jellyfin's
    //      StreamBuilder to prefer stream.mp4 over HLS whenever source multichannel audio
    //      exceeded MPEG-TS AAC channel conditions, hijacking H.264/HEVC playback into
    //      an unseekable progressive stream.
    //
    // Segmented HLS (Protocol: 'hls') provides clean keyframe alignment, precise PTS/DTS
    // synchronization across chunks, and native hardware seeking through master.m3u8.
    // =========================================================================

    // -------------------------------------------------------------------------
    // Secondary fMP4 HLS profile (Tizen 6+ only by default)
    // -------------------------------------------------------------------------
    // Only added when fMP4 is supported but NOT already the primary container.
    // If forceFmp4Hls is true, the primary profile above is already mp4, so
    // there is nothing extra to push here — avoid a duplicate.
    if (supportsFmp4Hls && !forceFmp4Hls) {
        for (const audioCodec of transAudioProfileCodecs) {
            transcodingProfiles.push({
                Container: 'mp4',
                Type: 'Video',
                // Use fmp4TransVideoCodecs here — this is the key difference from the TS profile.
                // fMP4 (MP4 container) can carry AV1 and VP9, so we advertise them as copyable.
                // This allows Jellyfin to pick this profile for AV1/VP9 sources with incompatible
                // audio (e.g. DTS-HD MA): it will copy the video stream and only transcode audio.
                AudioCodec: audioCodec,
                VideoCodec: fmp4TransVideoCodecs,
                Context: 'Streaming',
                Protocol: 'hls',
                // On Tizen 6+ the transMaxAudioChannels is full surround (AC3/EAC3),
                // which fMP4 HLS handles without issue.
                MaxAudioChannels: transMaxAudioChannels,
                MinSegments: isHtml5 ? 1 : 2,
                SegmentLength: effectiveSegmentLength,
                // BreakOnNonKeyFrames with fMP4: must be true for HTML5/HLS.js so Jellyfin
                // maintains accurate seek timestamps and copypriorss audio sync.
                BreakOnNonKeyFrames: isHtml5 ? true : false,
                EnableAudioVbrEncoding: isHtml5 ? !PlayerSettings.get('disableVbrAudio') : false
            });
        }
    }

    const h264Level = caps.uhd ? '51' : '42'; // Spec sheets note: FHD models support Level 4.2

    // HEVC Level limits based on specs:
    // FHD (caps.uhd is false) -> Level 4.1 (123)
    // UHD (caps.uhd or caps.uhd8K) -> Level 6.1 (183) across all UHD Samsung TV hardware (aligns with WebProfile).
    // Broadcasters frequently encode 4K 50p/60p streams at Level 5.2 (156) or Level 6.0/6.1.
    let hevcLevel = '123';
    if (caps.uhd || caps.uhd8K) {
        hevcLevel = '183';
    }

    const hdrCondition = !enableHDR
        ? [{ Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR', IsRequired: false }]
        : [];

    // Samsung TVs do not natively support Dolby Vision and lack a hardware DV decoder.
    // However, they can play the HDR10/HDR10+ compatibility/fallback layer of Dolby Vision
    // Profile 7 and Profile 8 encodes flawlessly.
    //
    // CRITICAL DETAIL:
    // Raw 'DOVI' (typically Profile 5) lacks a fallback layer and must be transcoded to SDR.
    // More importantly, advertising raw 'DOVI' support in the profile makes the Jellyfin server
    // assume the client has native Dolby Vision support, causing it to copy the video stream
    // and tag it as 'dvh1' inside HLS fMP4 segments. The Tizen AVPlay engine cannot parse
    // Dolby Vision configuration parameters inside the MP4 headers, leading to indefinite buffering.
    //
    // By excluding raw 'DOVI' but retaining compatibility range types ('DOVIWithHDR10', etc.),
    // we tell the server that we only support playing the base compatibility layer. The server
    // will copy the HEVC video stream but tag it as standard HEVC 'hvc1' without the DV boxes,
    // which plays perfectly on Tizen (exactly as it does in the official client).
    //
    // Ensure generic 'HDR' is included alongside specific formats (HDR10, HLG, etc.)
    // because Jellyfin frequently flags HLG broadcasts and uncalibrated HDR streams
    // with VideoRangeType: 'HDR'.
    const hevcVideoRangeTypes = enableHDR
        ? 'SDR|HDR|HDR10|HDR10Plus|HLG|DOVIWithHDR10|DOVIWithHDR10Plus|DOVIWithHLG|DOVIWithSDR|DOVIWithEL|DOVIWithELHDR10Plus|DOVIInvalid'
        : 'SDR|DOVIWithSDR';

    const codecProfiles = [
        {
            Type: 'Video',
            Codec: 'h264',
            Conditions: [
                {
                    Condition: 'EqualsAny',
                    Property: 'VideoProfile',
                    Value: 'high|main|baseline|constrained baseline|high 10',
                    IsRequired: false
                },
                { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: h264Level, IsRequired: false },
                { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
                { Condition: 'LessThanEqual', Property: 'RefFrames', Value: '16', IsRequired: false },
                /*
                 * Interlaced H264 restriction — AVPlay-only:
                 *
                 * Samsung's AVPlay HLS parser crashes (PLAYER_ERROR_NOT_SUPPORTED_FORMAT) when
                 * it encounters interlaced H264 frames inside an HLS TS stream. The fix is to
                 * require IsInterlaced=false in the CodecProfile so that Jellyfin will transcode
                 * (deinterlace) before delivering the stream.
                 *
                 * The HTML5/Chromium backend Software H264 decoder is fully spec-compliant and
                 * handles interlaced content natively — no deinterlacing transcode needed there.
                 * We therefore skip this condition when the caller has indicated html5 backend,
                 * allowing the server to direct-stream (or direct-play) interlaced content.
                 */
                ...(!isHtml5
                    ? [
                          {
                              Condition: 'Equals',
                              Property: 'IsInterlaced',
                              Value: 'false',
                              IsRequired: true
                          }
                      ]
                    : []),
                ...hdrCondition
            ]
        },
        // ---------------------------------------------------------------------
        // Video Audio Channel Cap Condition
        // ---------------------------------------------------------------------
        // In Jellyfin's DLNA profile schema, Type: 'VideoAudio' evaluates the
        // audio streams embedded inside video containers (MKV, MP4, TS, etc.).
        // Without this, the server only matches Type: 'Audio' against pure audio
        // files (music), allowing video tracks with higher channel counts (e.g. 7.1)
        // to bypass user settings and attempt native DirectPlay on AVPlay.
        // ---------------------------------------------------------------------
        {
            Type: 'VideoAudio',
            Conditions: [
                {
                    Condition: 'LessThanEqual',
                    Property: 'AudioChannels',
                    // ProfileCondition.Value must be a string in Jellyfin's schema
                    Value: maxAudioChannelsStr,
                    IsRequired: false
                }
            ]
        },
        // ---------------------------------------------------------------------
        // Standalone Audio Channel Cap Condition
        // ---------------------------------------------------------------------
        // Enforces maximum audio channels for music and standalone audio tracks.
        // ---------------------------------------------------------------------
        {
            Type: 'Audio',
            Conditions: [
                {
                    Condition: 'LessThanEqual',
                    Property: 'AudioChannels',
                    // ProfileCondition.Value must be a string in Jellyfin's schema
                    Value: maxAudioChannelsStr,
                    IsRequired: false
                }
            ]
        },
        // -----------------------------------------------------------------------
        // Block interlaced TS/MPEGTS from DirectPlay for H.264 and MPEG-2.
        //
        // HDHomeRun ATSC 1.0 broadcasts are typically interlaced MPEG-2 or
        // interlaced H.264. When we include ts/mpegts in DirectPlayProfiles,
        // the server evaluates these CodecProfile conditions to determine if
        // DirectPlay is actually viable.
        //
        // Explicitly scoping to h264 and mpeg2video ensures that progressive HEVC
        // 4K broadcasts (e.g. DVB UHD) are not blocked from DirectPlay by this check.
        // -----------------------------------------------------------------------
        ...(!isHtml5
            ? [
                  {
                      Type: 'Video',
                      Container: 'ts,mpegts',
                      Codec: 'h264,mpeg2video',
                      Conditions: [
                          {
                              Condition: 'Equals',
                              Property: 'IsInterlaced',
                              Value: 'false',
                              IsRequired: false
                          }
                      ]
                  }
              ]
            : [])
    ];

    // =========================================================================
    // CodecProfile for AAC:
    // Samsung Smart TVs natively decode AAC up to 5.1 (6 channels) across all
    // progressive containers (MKV, MP4, etc.) on all Tizen versions.
    //
    // Previously, capping AAC at 2 channels here on Tizen < 6 caused Jellyfin to
    // reject DirectPlay for all AAC 5.1 media with AudioCodecNotSupported /
    // AudioChannelsNotSupported, forcing server-side audio transcoding and breaking
    // prewarm cache for standard 5.1 movie/series releases.
    //
    // Hardware constraints:
    // 1. Samsung hardware decoders support up to 6 channels (5.1) for AAC.
    //    For 7.1 AAC tracks, hardware decoding is unsupported, so we clamp the
    //    permitted AAC channel cap to at most 6 (even if 7.1 TrueHD/DTS is enabled).
    // 2. If the user explicitly configured allowedAudioChannels (e.g. 2 for stereo),
    //    maxAudioChannels will respect that preference.
    // =========================================================================
    const maxAacChannelsStr = String(Math.min(maxAudioChannels, 6));

    codecProfiles.push(
        {
            Type: 'VideoAudio',
            Codec: 'aac',
            Conditions: [
                {
                    Condition: 'LessThanEqual',
                    Property: 'AudioChannels',
                    // Permit DirectPlay of AAC up to 6 channels (5.1) across progressive containers
                    Value: maxAacChannelsStr,
                    IsRequired: false
                }
            ]
        },
        {
            Type: 'Audio',
            Codec: 'aac',
            Conditions: [
                {
                    Condition: 'LessThanEqual',
                    Property: 'AudioChannels',
                    // Standalone music and audiobooks in AAC format
                    Value: maxAacChannelsStr,
                    IsRequired: false
                }
            ]
        }
    );

    // =========================================================================
    // MPEG-TS Container Restriction for Legacy Tizen (< 6.0)
    // =========================================================================
    // On Tizen < 6 AVPlay, multichannel (5.1+) AAC inside MPEG-TS transport
    // streams can trigger PLAYER_ERROR_NOT_SUPPORTED_FORMAT in the hardware TS
    // demuxer due to LATM/ADTS framing incompatibilities in the PMT.
    // We restrict AAC to stereo specifically when packaged inside ts/mpegts
    // containers on legacy AVPlay. Standard progressive containers (MKV, MP4)
    // decode AAC 5.1 natively and are unaffected.
    // =========================================================================
    if (!isHtml5 && caps.tizenVersion < 6) {
        codecProfiles.push({
            Type: 'VideoAudio',
            Container: 'ts,mpegts',
            Codec: 'aac',
            Conditions: [
                {
                    Condition: 'LessThanEqual',
                    Property: 'AudioChannels',
                    Value: '2',
                    IsRequired: false
                }
            ]
        });
    }

    // Explicitly force transcoding of DTS/TrueHD tracks if the user
    // has disabled passthrough for them.
    if (!enableDts) {
        codecProfiles.push({
            Type: 'VideoAudio',
            Codec: 'dts,dca,dts-hd,dts-ma,dts-x',
            Conditions: [{ Condition: 'Equals', Property: 'AudioChannels', Value: '0', IsRequired: true }]
        });
    }
    if (!enableTrueHd) {
        codecProfiles.push({
            Type: 'VideoAudio',
            Codec: 'truehd',
            Conditions: [{ Condition: 'Equals', Property: 'AudioChannels', Value: '0', IsRequired: true }]
        });
    }

    if (enableHEVC) {
        codecProfiles.push({
            Type: 'Video',
            Codec: 'hevc,h265',
            Conditions: [
                {
                    Condition: 'EqualsAny',
                    Property: 'VideoProfile',
                    Value: 'main|main 10|main 10@*|high|main 10 high|main 10 still picture',
                    IsRequired: false
                },
                {
                    Condition: 'EqualsAny',
                    Property: 'VideoRangeType',
                    Value: hevcVideoRangeTypes,
                    IsRequired: false
                },
                { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: hevcLevel, IsRequired: false },
                { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '10', IsRequired: false }
            ]
        });
    }

    if (enableVP9) {
        codecProfiles.push({
            Type: 'Video',
            Codec: 'vp9',
            Conditions: [
                {
                    Condition: 'EqualsAny',
                    Property: 'VideoProfile',
                    Value: enableHDR ? 'profile 0|profile 2' : 'profile 0',
                    IsRequired: false
                },
                ...hdrCondition
            ]
        });
    }

    if (enableAV1) {
        codecProfiles.push({
            Type: 'Video',
            Codec: 'av1',
            Conditions: [
                { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '15', IsRequired: false },
                {
                    Condition: 'LessThanEqual',
                    Property: 'VideoBitDepth',
                    Value: enableHDR ? '10' : '8',
                    IsRequired: false
                },
                ...hdrCondition
            ]
        });
    }

    // -------------------------------------------------------------------------
    // DirectStreamProfiles — progressive container output for DirectStream.
    // -------------------------------------------------------------------------
    // Gated under direct playback mode (aligns with WebOSProfile).
    // When playbackMode is 'remux', 'transcode', 'transcodeVideo', or 'transcodeAudio',
    // DirectStreamProfiles is omitted so Jellyfin falls through to TranscodingProfiles
    // (HLS master.m3u8). This guarantees that files needing audio transcoding or remuxing
    // get delivered as seekable HLS chunks via FFmpeg instead of an unseekable progressive stream.
    // -------------------------------------------------------------------------
    const directStreamProfiles =
        playbackMode !== 'transcode' &&
        playbackMode !== 'remux' &&
        playbackMode !== 'transcodeVideo' &&
        playbackMode !== 'transcodeAudio'
            ? [
                  {
                      Container: 'mp4',
                      Type: 'Video',
                      VideoCodec: [directVideoCodecs, enableAV1 ? 'av1' : '', enableVP9 ? 'vp9' : '']
                          .filter(Boolean)
                          .join(','),
                      AudioCodec: directAudioCodecs
                  }
              ]
            : [];

    // Video size limit (see BaseProfile.buildVideoSizeLimitProfiles)
    codecProfiles.push(...BaseProfile.buildVideoSizeLimitProfiles(caps));

    return {
        Name: `Litefin Tizen ${caps.tizenVersion}${isHtml5 ? ' (HTML5)' : ''}${playbackMode !== 'auto' ? ` (${playbackMode})` : ''}`,
        MaxStreamingBitrate: maxBitrate,
        MaxStaticBitrate: maxBitrate,
        MaxStaticMusicBitrate: 40000000,
        MusicStreamingTranscodingBitrate: 384000,
        DirectPlayProfiles: directPlayProfiles,
        DirectStreamProfiles: directStreamProfiles,
        TranscodingProfiles: transcodingProfiles,
        CodecProfiles: codecProfiles,
        SubtitleProfiles: BaseProfile.getSubtitleProfiles(),
        ResponseProfiles: BaseProfile.getResponseProfiles()
    };
}

export function getDeviceId() {
    const caps = getDeviceCapabilities();
    return caps.deviceId;
}

export function getDeviceName() {
    const caps = getDeviceCapabilities();
    return caps.modelName || `Samsung TV Tizen ${caps.tizenVersion}`;
}
