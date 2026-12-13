// Native companion launch, not an in-process JellyfinPlayer backend.
export const STARFISH_APP_ID = 'org.litefin.starfishtest';

// A successful/uncertain launch may background Litefin before its service callback.
// Only the next genuine background -> foreground cycle qualifies; a launch that
// never backgrounds the app expires quickly. No persistent flag across cold starts.
let returnHandoff = null;
const HANDOFF_WINDOW_MS = 30000;

export function markStarfishBackgrounded(now = Date.now()) {
    if (!returnHandoff) return;
    if (!returnHandoff.backgrounded && now - returnHandoff.startedAt > HANDOFF_WINDOW_MS) {
        returnHandoff = null;
        return;
    }
    returnHandoff.backgrounded = true;
}

export function consumeStarfishReturn() {
    const returning = returnHandoff?.backgrounded === true;
    returnHandoff = null;
    return returning;
}


export function singleFileSource(item) {
    if (!item || !['Movie', 'Episode'].includes(item.Type) || !item.Id) return null;
    const sources = item.MediaSources;
    if (!Array.isArray(sources) || sources.length !== 1) return null;
    const source = sources[0];
    if (source.Protocol && String(source.Protocol).toLowerCase() !== 'file') return null;
    if (source.IsRemote || source.IsInfiniteStream || source.RequiresOpening) return null;
    const streams = source.MediaStreams?.length ? source.MediaStreams : (item.MediaStreams || []);
    if (!streams.some(s => s.Type === 'Video')) return null;
    return source;
}

export function isProfile7(item) {
    const source = singleFileSource(item);
    if (!source) return false;
    return (source.MediaStreams?.length ? source.MediaStreams : (item.MediaStreams || [])).some(s =>
        s.Type === 'Video' && String(s.Codec || '').toLowerCase() === 'hevc' &&
        (s.DvProfile != null ? Number(s.DvProfile) === 7 : /\bprofile\s*7\b/i.test(s.VideoDoViTitle || '')));
}

export function isStarfishEnabled(mode) {
    return mode === 'auto' || mode === 'starfish';
}

export function shouldLaunchStarfish({item, mode, resume, ghostMode, isShufflePlay, targetItem, syncPlay, forceTranscode, customHeaders}) {
    if (item?.isIntro || ghostMode || isShufflePlay || targetItem || syncPlay || forceTranscode || customHeaders || !singleFileSource(item)) return false;
    return mode === 'starfish' || (mode === 'auto' && isProfile7(item));
}

export function buildStarfishRequest(api, item, {resume = false, audioStreamIndex, subtitleStreamIndex} = {}) {
    if (!singleFileSource(item) || !api.accessToken) throw new Error('Unsupported item or missing session');
    const server = String(api.serverUrl || '');
    if (!/^https?:\/\//i.test(server) || /^https?:\/\/(localhost|127(?:\.\d+){3}|\[::1\])(?=[:/]|$)/i.test(server)) {
        throw new Error('Use the network address of your Jellyfin server');
    }
    // The exact original-file endpoint verified on LG B1. Only one media source is allowed.
    const uri = api.buildUrl('/Items/' + encodeURIComponent(item.Id) + '/Download?api_key=' + encodeURIComponent(api.accessToken));
    const params = { uri, title: String(item.Name || 'Video'), returnToLitefin: true };
    const source = singleFileSource(item);
    const ticks = Number(item.UserData?.PlaybackPositionTicks || 0);
    if (resume && Number.isSafeInteger(ticks) && ticks > 0) params.startUs = Math.floor(ticks / 10);
    const streams = source.MediaStreams?.length ? source.MediaStreams : (item.MediaStreams || []);
    const embedded = (type, index) => Number.isInteger(index) && index >= 0 && streams.some(s => s.Type === type && s.Index === index && !s.IsExternal);
    if (embedded('Audio', audioStreamIndex)) params.audioIndex = audioStreamIndex;
    if (subtitleStreamIndex === -1 || embedded('Subtitle', subtitleStreamIndex)) params.subtitleIndex = subtitleStreamIndex;
    // Jellyfin session reporting uses the same server and token as the original-file request.
    // No report for an Emby server or missing identity; don't log these launch parameters.
    if (api.deviceId && !api.isEmby?.()) {
        params.report = { itemId: String(item.Id), mediaSourceId: String(source.Id || item.Id),
            deviceId: String(api.deviceId), deviceName: String(api.deviceName || "LG webOS"), api_key: String(api.accessToken),
            playSessionId: Array.from({length: 32}, () => Math.floor(Math.random() * 16).toString(16)).join('') };
    }
    return params;
}

export function launchStarfish(params, service = typeof window !== 'undefined' && window.webOS?.service) {
    return new Promise((resolve, reject) => {
        if (!service || typeof service.request !== 'function') return reject(new Error('webOS launch unavailable'));
        const handoff = params?.returnToLitefin === true ? { startedAt: Date.now(), backgrounded: false } : null;
        if (handoff) returnHandoff = handoff;
        let done = false;
        const finish = (ok, uncertain = false) => {
            if (done) return;
            done = true;
            clearTimeout(timeout);
            if (!ok && !uncertain && returnHandoff === handoff) returnHandoff = null;
            if (ok) resolve(); else { const error = new Error('Starfish launch failed'); error.uncertain = uncertain; reject(error); }
        };
        const timeout = setTimeout(() => finish(false, true), 8000);
        try {
            service.request('luna://com.webos.applicationManager', {
                method: 'launch', parameters: { id: STARFISH_APP_ID, params },
                onSuccess: reply => finish(reply?.returnValue !== false),
                onFailure: () => finish(false)
            });
        } catch (_) { finish(false); }
    });
}
