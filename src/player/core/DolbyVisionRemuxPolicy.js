/**
 * Selective container workaround for the native webOS player before webOS 25.
 * Callers must explicitly opt in. Missing or conflicting source metadata is not
 * a reason to modify other media versions or explicitly selected playback modes.
 * @param {Object} options Playback context and selected media source
 * @returns {boolean} Whether to remove MKV from the negotiated device profile
 */
export function shouldAutoRemuxDolbyVision({ backend, webosVersion, source, item, mode = 'auto' }) {
    if (backend !== 'webos' || !(webosVersion > 0 && webosVersion < 25) || mode !== 'auto') return false;
    if (item?.Type === 'TvChannel' || item?.MediaType === 'Audio') return false;

    const metadata = source || item;
    const container = String(metadata?.Container || '').toLowerCase();
    const path = String(metadata?.Path || '').toLowerCase();
    if (!container.split(',').some((c) => ['mkv', 'matroska'].includes(c.trim())) &&
        (container || !path.endsWith('.mkv'))) return false;

    const video = metadata?.MediaStreams?.find((s) => String(s.Type || '').toLowerCase() === 'video');
    if (!video) return false;
    const profile = video.DvProfile;
    if (profile != null && profile !== '' && Number(profile) !== 8) return false;
    const compatibility = video.DvBlSignalCompatibilityId;
    if (compatibility != null && compatibility !== '' && Number(compatibility) !== 1) return false;

    const namedProfile = /(?:profile|профиль)\s*(\d+)(?:\.(\d+))?/i.exec(String(video.VideoDoViTitle || ''));
    if (namedProfile && (Number(namedProfile[1]) !== 8 || (namedProfile[2] && Number(namedProfile[2]) !== 1))) return false;

    const ranges = [video.VideoRangeType, video.ExtendedVideoRangeType].map((v) => String(v || '').toUpperCase());
    if (ranges.some((v) => ['DOVIWITHEL', 'DOVIWITHELHDR10PLUS', 'DOVIWITHHLG', 'DOVIWITHSDR', 'DOVIINVALID'].includes(v))) return false;
    return (Number(profile) === 8 && Number(compatibility) === 1) ||
        Boolean(namedProfile && Number(namedProfile[1]) === 8 && Number(namedProfile[2]) === 1) ||
        ranges.includes('DOVIWITHHDR10') || ranges.includes('DOVIWITHHDR10PLUS');
}

/**
 * Detect a PlaybackInfo result that still permits raw file playback.
 * @param {Object} source Jellyfin media source
 * @returns {boolean}
 */
export function isRawPlayback(source) {
    return Boolean(source?.SupportsDirectPlay || (source?.SupportsDirectStream && !source?.TranscodingUrl));
}
