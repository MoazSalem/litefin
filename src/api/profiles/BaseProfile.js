/**
 * ============================================================================
 * Litefin — Base Profile Helpers
 * ============================================================================
 * Shared logic for building basic profile components (like Subtitles)
 * that are common across Tizen, WebOS, and Web platforms.
 * ============================================================================
 */

import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { storage } from '../../utils/StorageService.js';

/** Legacy 'NNNNp' values of the maxResolution setting, as width/height. */
const LEGACY_RESOLUTIONS = {
    '720p': { width: 1280, height: 720 },
    '1080p': { width: 1920, height: 1080 },
    '2160p': { width: 3840, height: 2160 },
    '4320p': { width: 7680, height: 4320 }
};

export class BaseProfile {
    /**
     * Parse the "Max resolution" player setting.
     *
     * The settings menu stores 'WIDTHxHEIGHT' values (e.g. '1920x1080'). The
     * 'NNNNp' form (e.g. '1080p') is also accepted, for older stored values.
     * @param {string} [value] - Setting value; defaults to the stored setting
     * @returns {{width: number, height: number}|null} null for 'auto' or an unrecognised value
     */
    static getMaxResolution(value = PlayerSettings.get('maxResolution')) {
        if (!value || value === 'auto') return null;
        const text = String(value).trim().toLowerCase();
        if (LEGACY_RESOLUTIONS[text]) return { ...LEGACY_RESOLUTIONS[text] };
        const match = /^(\d+)x(\d+)$/.exec(text);
        if (!match) return null;
        const width = parseInt(match[1], 10);
        const height = parseInt(match[2], 10);
        return width > 0 && height > 0 ? { width, height } : null;
    }

    /**
     * Whether a codec profile is a video size limit: a Video profile for every
     * codec and container whose conditions are only Width / Height limits.
     * Playback modes that drop codec restrictions keep it, because a video
     * larger than the panel can decode fails in every mode.
     * @param {Object} codecProfile - Entry of DeviceProfile.CodecProfiles
     * @returns {boolean}
     */
    static isVideoSizeLimitProfile(codecProfile) {
        return Boolean(
            codecProfile &&
            codecProfile.Type === 'Video' &&
            !codecProfile.Codec &&
            !codecProfile.Container &&
            Array.isArray(codecProfile.Conditions) &&
            codecProfile.Conditions.length > 0 &&
            codecProfile.Conditions.every((c) => c.Property === 'Width' || c.Property === 'Height')
        );
    }

    /**
     * Codec profile that limits the video size to caps.maxVideoWidth x caps.maxVideoHeight.
     *
     * The server only scales a transcode down when it has to cut the bitrate. A 4K
     * file whose bitrate is already under MaxStreamingBitrate is otherwise
     * transcoded at full size, which a 1080p panel can't decode (playback error).
     * A Video codec profile with no Codec applies to every codec: the server uses
     * Width / Height as MaxWidth / MaxHeight for transcodes, and transcodes larger
     * sources instead of direct-playing them.
     * @param {Object} caps - Result of getDeviceCapabilities()
     * @returns {Array} One codec profile, or none when there is no known limit
     */
    static buildVideoSizeLimitProfiles(caps) {
        if (!caps.maxVideoWidth || !caps.maxVideoHeight) return [];
        return [
            {
                Type: 'Video',
                Conditions: [
                    {
                        Condition: 'LessThanEqual',
                        Property: 'Width',
                        Value: String(caps.maxVideoWidth),
                        IsRequired: false
                    },
                    {
                        Condition: 'LessThanEqual',
                        Property: 'Height',
                        Value: String(caps.maxVideoHeight),
                        IsRequired: false
                    }
                ]
            }
        ];
    }

    /**
     * The version to play when the user hasn't picked one.
     *
     * The server's first version wins, unless its video is larger than the
     * device can decode (caps.maxVideoWidth x caps.maxVideoHeight, e.g. a 4K
     * version first on a 1080p panel). Then the first version known to fit is
     * preferred, so it plays as it is instead of being transcoded down. A
     * version with no known video size is never judged too large.
     * @param {Array} mediaSources - The item's MediaSources, in the server's order
     * @param {Object} [caps] - Result of getDeviceCapabilities()
     * @returns {Object|null} A MediaSource, or null when there are none
     */
    static preferredMediaSource(mediaSources, caps) {
        if (!Array.isArray(mediaSources) || mediaSources.length === 0) return null;
        const first = mediaSources[0];
        const maxWidth = caps && caps.maxVideoWidth;
        const maxHeight = caps && caps.maxVideoHeight;
        if (!maxWidth || !maxHeight || mediaSources.length < 2) return first;

        const size = (source) => {
            const video = (source.MediaStreams || []).find((s) => s.Type === 'Video');
            return video && video.Width > 0 && video.Height > 0 ? { width: video.Width, height: video.Height } : null;
        };
        const tooLarge = (source) => {
            const s = size(source);
            return Boolean(s && (s.width > maxWidth || s.height > maxHeight));
        };
        if (!tooLarge(first)) return first;
        return (
            mediaSources.find((source) => {
                const s = size(source);
                return s && s.width <= maxWidth && s.height <= maxHeight;
            }) || first
        );
    }

    /**
     * Strip Matroska ('mkv' / 'matroska') from both DirectPlayProfiles and
     * DirectStreamProfiles on a Jellyfin DeviceProfile.
     *
     * Stripping from DirectPlayProfiles alone is not enough on platforms like
     * webOS whose DirectStreamProfiles also declare 'mkv' — Jellyfin would
     * otherwise fall back to DirectStream over progressive HTTP (/stream.mkv)
     * instead of remuxing through TranscodingProfiles (HLS TS / fMP4).
     *
     * @param {Object} deviceProfile - Mutable Jellyfin DeviceProfile object
     */
    static stripMkvContainerFromProfiles(deviceProfile) {
        if (!deviceProfile || typeof deviceProfile !== 'object') return;

        // Target both DirectPlayProfiles and DirectStreamProfiles so the server
        // cannot serve a raw MKV byte-stream on either path.
        const profileKeys = ['DirectPlayProfiles', 'DirectStreamProfiles'];

        for (const key of profileKeys) {
            const profiles = deviceProfile[key];
            if (!Array.isArray(profiles)) continue;

            for (const profile of profiles) {
                if (typeof profile.Container !== 'string') continue;

                // Filter out both 'mkv' and 'matroska' container tokens
                const containers = profile.Container.split(',').filter((c) => {
                    const normalized = c.trim().toLowerCase();
                    return normalized !== 'mkv' && normalized !== 'matroska';
                });
                profile.Container = containers.join(',');
            }

            // Drop any profile entries that became empty after removing MKV
            deviceProfile[key] = profiles.filter((p) => typeof p.Container !== 'string' || p.Container.length > 0);
        }
    }

    /**
     * Build the standard subtitle profiles array based on the subtitleBurnIn setting.
     * @returns {Array} List of subtitle profiles
     */
    static getSubtitleProfiles() {
        const subtitleBurnIn = PlayerSettings.get('subtitleBurnIn') || '';
        const pgsMode = PlayerSettings.get('pgsPlaybackMode') || 'client';

        const textSubtitleProfiles = [
            { Format: 'srt', Method: 'External' },
            { Format: 'subrip', Method: 'External' },
            { Format: 'vtt', Method: 'External' },
            { Format: 'smi', Method: 'External' },
            { Format: 'ttml', Method: 'External' },
            { Format: 'sub', Method: 'External' },
            { Format: 'vtt', Method: 'Hls' }
        ];

        const complexSubtitleMethod =
            subtitleBurnIn === 'all' || subtitleBurnIn === 'allcomplex' || subtitleBurnIn === 'auto'
                ? 'Encode'
                : 'External';

        const complexTextSubtitleProfiles = [
            { Format: 'ass', Method: complexSubtitleMethod },
            { Format: 'ssa', Method: complexSubtitleMethod }
        ];

        // ====================================================================
        // Bitmap subtitle delivery method:
        //
        // 'External' → Jellyfin serves the raw .sup/.vobsub file via the
        //   /Subtitles/{index}/Stream.sup endpoint. Our PGSRenderer fetches
        //   this directly and renders it as a canvas overlay, completely
        //   independent of the video pipeline. This is the correct mode when
        //   the client can handle PGS itself.
        //
        // 'Embed' → Jellyfin tries to mux the bitmap subtitle track into the
        //   output container. For HLS/TS transcodes this is IMPOSSIBLE, so
        //   the server falls back to burning the subtitles into the video
        //   frames (hard-encoding), which forces a full video transcode.
        //
        // 'Encode' → explicit burn-in: always encode into video frames.
        // ====================================================================
        let bitmapSubtitleMethod =
            subtitleBurnIn === 'all' || subtitleBurnIn === 'allcomplex' || subtitleBurnIn === 'auto'
                ? 'Encode'
                : 'External';

        if (pgsMode === 'burn') {
            bitmapSubtitleMethod = 'Encode';
        }

        // We MUST declare 'External' support for PGS even when the user selects 'disable',
        // otherwise Jellyfin will forcefully transcode the video to burn them in if a PGS
        // track is set as default. The UI will hide the track from the user, and SubtitleManager
        // will refuse to render it, achieving a clean 'disable' without breaking DirectPlay.
        const bitmapSubtitleProfiles = [
            { Format: 'pgs', Method: bitmapSubtitleMethod },
            { Format: 'pgssub', Method: bitmapSubtitleMethod },
            { Format: 'dvdsub', Method: bitmapSubtitleMethod },
            { Format: 'dvbsub', Method: bitmapSubtitleMethod }
        ];

        if (subtitleBurnIn === 'all') {
            return [
                { Format: 'srt', Method: 'Encode' },
                { Format: 'subrip', Method: 'Encode' },
                { Format: 'vtt', Method: 'Encode' },
                { Format: 'ass', Method: 'Encode' },
                { Format: 'ssa', Method: 'Encode' },
                { Format: 'smi', Method: 'Encode' },
                { Format: 'ttml', Method: 'Encode' },
                { Format: 'sub', Method: 'Encode' },
                ...bitmapSubtitleProfiles
            ];
        }

        return [
            ...textSubtitleProfiles,
            ...complexTextSubtitleProfiles,
            ...bitmapSubtitleProfiles,
            { Format: 'srt', Method: 'Embed' },
            { Format: 'subrip', Method: 'Embed' },
            { Format: 'vtt', Method: 'Embed' }
        ];
    }

    /**
     * Build standard response profiles.
     */
    static getResponseProfiles() {
        return [
            {
                Type: 'Video',
                Container: 'm4v',
                MimeType: 'video/mp4'
            },
            {
                Type: 'Video',
                Container: 'mkv',
                MimeType: 'video/x-matroska'
            }
        ];
    }

    /**
     * Generates or retrieves a persistent ID for the device based on a prefix.
     * @param {string} prefix e.g. 'litefin_webos_'
     */
    static getFallbackDeviceId(prefix) {
        let deviceId = storage.getItem('litefin_device_id');
        if (!deviceId) {
            deviceId = prefix + Date.now().toString(36) + Math.random().toString(36).substring(2);
            storage.setItem('litefin_device_id', deviceId);
        }
        return deviceId;
    }

    /**
     * AudioCodec values for the per-codec video TranscodingProfiles. Jellyfin does not treat E-AC-3
     * as an encode target (ffmpeg's encoder is worse than AC-3 at the same bitrate), so a profile
     * offering E-AC-3 alone gets that weaker encoder for other sources, and MP3 when an E-AC-3 source
     * has to be re-encoded (e.g. downmixed to stereo). Paired with the next codec, E-AC-3 is still
     * copied when it can be and the server encodes the next codec otherwise.
     * @param {string[]} codecs - Transcode audio codecs in order of preference
     * @returns {string[]} One AudioCodec value per transcoding profile
     */
    static getTranscodeAudioCodecs(codecs) {
        return codecs.map((codec, i) => (codec === 'eac3' && i + 1 < codecs.length ? `eac3,${codecs[i + 1]}` : codec));
    }
}
