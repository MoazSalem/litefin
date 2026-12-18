// SPDX-License-Identifier: MPL-2.0
// Deliberately narrow capability gate for the Phase4 native service.
import { singleFileSource, isProfile7, buildStarfishSourceUrl, validStarfishAuthToken } from './StarfishSource.js';
export function privateHttp(url) {
    if (typeof url !== 'string' || url.length > 2047 || /[\\\s"#@?]|\.\./.test(url)) return false;
    const m = /^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?\//.exec(url);
    if (!m) return false;
    const a = m.slice(1, 5).map(Number);
    return a.every((n,i) => n <= 255 && String(n) === m[i+1]) && (!m[5] || (+m[5] > 0 && +m[5] <= 65535)) &&
        (a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168));
}
export function starfishAudioKind(stream) {
    if (!stream || stream.IsExternal) return null;
    const codec=String(stream.Codec).toLowerCase();
    if (['dts','dtshd','dts-hd','dca','truehd'].includes(codec)) return 'ac3';
    if (['ac3','eac3'].includes(codec)) return 'direct';
    if (codec==='aac' && (!stream.Profile || /^(lc|aac lc|aac-lc)$/i.test(stream.Profile))) return 'direct';
    return null;
}
export function starfishTrackRequest(request, source, index) {
    if (!request) return null;
    const audio=(source?.MediaStreams || []).filter(s=>s.Type==='Audio');
    const ordinal=audio.findIndex(s=>s.Index===Number(index));
    if (ordinal<0 || ordinal>255 || !starfishAudioKind(audio[ordinal])) return null;
    return {...request,audio:ordinal,audioStreamIndex:audio[ordinal].Index};
}
export function integratedRequest({mode, item, source, options = {}, api, manualBitrate, forceTranscode, subtitleBurnIn, headers}) {
    if (mode !== 'integrated' && mode !== 'integrated-auto') return null;
    if (forceTranscode || manualBitrate || subtitleBurnIn === 'all' || options.isIntro || options.ghostMode || options.syncPlay ||
        (options.playbackMode && !['auto','directplay'].includes(String(options.playbackMode).toLowerCase()))) return null;
    const original = singleFileSource(item);
    if (!original || !source || (original.Id && source.Id !== original.Id) || item.isIntro || api?.isEmby?.()) return null;
    const streams = original.MediaStreams?.length ? original.MediaStreams : item.MediaStreams || [];
    const video = streams.find(s => s.Type === 'Video');
    if (!video || !['hevc','h264'].includes(String(video.Codec).toLowerCase()) || video.IsInterlaced ||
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
        if (!privateHttp(uri) || !validStarfishAuthToken(authToken) || Object.keys(headers?.(uri) || {}).length) return null;
        return {url:uri, authToken, audio: chosen ? audio.indexOf(chosen) : -2, audioStreamIndex:chosen?.Index};
    } catch (_) { return null; }
}
