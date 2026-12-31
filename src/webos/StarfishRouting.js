// SPDX-License-Identifier: MPL-2.0
// Deliberately narrow capability gate for the Phase4 native service.
import { singleFileSource, isProfile7, buildStarfishSourceUrl, validStarfishAuthToken } from './StarfishSource.js';
export function plainHttp(url) {
    if (typeof url !== 'string' || url.length > 2047 || /[\\\s"#@?]|\.\./.test(url)) return false;
    const m = /^http:\/\/[^/:]+(?::(\d{1,5}))?\//.exec(url);
    return !!m && (!m[1] || (+m[1] > 0 && +m[1] <= 65535));
}
export function starfishAudioKind(stream) {
    if (!stream || stream.IsExternal) return null;
    const codec=String(stream.Codec).toLowerCase();
    if (['dts','dtshd','dts-hd','dca','truehd'].includes(codec)) return 'ac3';
    if (['ac3','eac3'].includes(codec)) return 'direct';
    if (codec==='aac' && (!stream.Profile || /^(lc|aac lc|aac-lc)$/i.test(stream.Profile))) return 'direct';
    return null;
}
// What the native service can play, from the server's metadata: keep in step with the checks
// in webos-starfish/native/src/container_source.c. Missing metadata is left to the service.
export function starfishVideoSupported(video, { dolbyVision = false } = {}) {
    const codec = String(video?.Codec).toLowerCase();
    if (!['hevc', 'h264'].includes(codec) || video.IsInterlaced) return false;
    const width = Number(video.Width) || 0;
    const height = Number(video.Height) || 0;
    if (width > 3840 || height > 2160) return false;
    if (Number(video.AverageFrameRate || video.RealFrameRate) > 60.1) return false;
    if (codec === 'h264') return width <= 1920 && height <= 1088 && !(Number(video.BitDepth) > 8);
    const profile = video.DvProfile == null ? null : Number(video.DvProfile);
    if (!profile) return true;
    const compatibility = video.DvBlSignalCompatibilityId == null ? null : Number(video.DvBlSignalCompatibilityId);
    // Converted to Profile 8.1; the service expects a UHD Blu-ray base layer
    if (profile === 7) return compatibility === null || compatibility === 6;
    if (video.ElPresentFlag) return false;
    // Without Dolby Vision the colours of Profile 5 are wrong, and 8.4 is better left to the regular player
    if (profile === 5) return dolbyVision;
    if (profile === 8) return compatibility === null || compatibility === 1 || (compatibility === 4 && dolbyVision);
    return false;
}
export function starfishTrackRequest(request, source, index) {
    if (!request) return null;
    const audio=(source?.MediaStreams || []).filter(s=>s.Type==='Audio');
    const ordinal=audio.findIndex(s=>s.Index===Number(index));
    if (ordinal<0 || ordinal>255 || !starfishAudioKind(audio[ordinal])) return null;
    return {...request,audio:ordinal,audioStreamIndex:audio[ordinal].Index};
}
export function integratedRequest({mode, item, source, options = {}, api, manualBitrate, forceTranscode, subtitleBurnIn, headers, dolbyVision = false}) {
    if (mode !== 'integrated' && mode !== 'integrated-auto') return null;
    if (forceTranscode || manualBitrate || subtitleBurnIn === 'all' || options._skipStarfish || options.isIntro || options.ghostMode || options.syncPlay ||
        (options.playbackMode && !['auto','directplay'].includes(String(options.playbackMode).toLowerCase()))) return null;
    const original = singleFileSource(item);
    if (!original || !source || (original.Id && source.Id !== original.Id) || item.isIntro || api?.isEmby?.()) return null;
    const streams = original.MediaStreams?.length ? original.MediaStreams : item.MediaStreams || [];
    const video = streams.find(s => s.Type === 'Video');
    if (!starfishVideoSupported(video, { dolbyVision }) ||
        !['mkv','mp4','m4v','matroska'].includes(String(original.Container || source.Container || '').toLowerCase())) return null;
    if (mode === 'integrated-auto' && !isProfile7(item) && !(Number(original.Bitrate || source.Bitrate) >= 50000000)) return null;
    // Prefer an already supported native track when no explicit track was requested.
    // Explicit DTS/TrueHD selection stays on Starfish and uses local AC3 encoding.
    const audio = streams.filter(s => s.Type === 'Audio');
    const direct = s => starfishAudioKind(s) === 'direct';
    const compatible = s => !!starfishAudioKind(s);
    const chosen = options.audioStreamIndex == null ? audio.find(s => s.IsDefault && direct(s)) || audio.find(direct) || audio.find(s => s.IsDefault && compatible(s)) || audio.find(compatible) : audio.find(s => s.Index === Number(options.audioStreamIndex));
    if (audio.length && (!chosen || !compatible(chosen) || audio.indexOf(chosen)>255)) return null;
    try {
        const uri = buildStarfishSourceUrl(api,item);
        const authToken = api.accessToken;
        if (!plainHttp(uri) || !validStarfishAuthToken(authToken) || Object.keys(headers?.(uri) || {}).length) return null;
        return {url:uri, authToken, audio: chosen ? audio.indexOf(chosen) : -2, audioStreamIndex:chosen?.Index};
    } catch (_) { return null; }
}
