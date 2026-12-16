// SPDX-License-Identifier: MPL-2.0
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

// Only the original-file endpoint for a single known media source.
export function buildStarfishSourceUrl(api, item) {
    if (!singleFileSource(item) || !api.accessToken) throw new Error('Unsupported item or missing session');
    return api.buildUrl('/Items/' + encodeURIComponent(item.Id) + '/Download?api_key=' + encodeURIComponent(api.accessToken));
}
