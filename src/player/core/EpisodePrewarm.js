import { MediaHelper } from './MediaHelper.js';
import { customHeaders } from '../../utils/CustomHeaders.js';

const MAX_BYTES = 4 * 1024 * 1024;
const SECOND = 10_000_000;

// Work backwards from the earliest opportunity to advance. Skip Intro supplies
// ordered, merged segments and seeks one second past the selected segment.
export function episodePrewarmAt(duration, upNext, outros = []) {
    let target = upNext > 0 && upNext < duration ? upNext : duration;
    let remaining = 60 * SECOND;
    for (let i = outros.length - 1; i >= 0; i--) {
        const { start, end } = outros[i];
        if (!(start > 0 && start < target && end > start)) continue;
        const playableTail = Math.max(0, target - (end + SECOND));
        if (playableTail >= remaining) break;
        remaining -= playableTail;
        target = start;
    }
    return Math.max(0, target - remaining);
}

// Use XHR so older TV engines can abort at headers, even without fetch streams.
// No data is retained by Litefin. The goal is to wake storage and warm the server cache.
export function warmStaticStream(options, done) {
    const source = options.mediaSource;
    if (!source?.SupportsDirectPlay || !source.SupportsDirectStream || source.Protocol !== 'File' ||
        source.IsInfiniteStream || source.LiveStreamId || source.RequiresOpening || source.IsRemote ||
        !source.Id || !source.Container || !options.authToken || !options.serverUrl) return null;

    const { url, playMethod, isHls } = MediaHelper.buildStreamUrl(options);
    const prefix = `${options.serverUrl}/Videos/${options.itemId}/stream.`;
    if (playMethod !== 'DirectPlay' || isHls || !url?.startsWith(prefix) || !url.includes('?Static=true&')) return null;

    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'arraybuffer';
    xhr.timeout = 12000;
    const headers = customHeaders.getHeadersForUrl(url, options.serverUrl);
    for (const key of Object.keys(headers || {})) {
        if (key.toLowerCase() !== 'range') xhr.setRequestHeader(key, headers[key]);
    }
    xhr.setRequestHeader('Range', `bytes=0-${MAX_BYTES - 1}`);
    let accepted = false;
    xhr.onreadystatechange = () => {
        if (xhr.readyState !== 2) return;
        const length = Number(xhr.getResponseHeader('Content-Length'));
        accepted = xhr.status === 206 && length > 0 && length <= MAX_BYTES;
        if (!accepted) xhr.abort();
    };
    xhr.onprogress = (event) => {
        if (event.loaded > MAX_BYTES) xhr.abort();
    };
    xhr.onloadend = () => {
        const bytes = xhr.response?.byteLength || 0;
        done(accepted && xhr.status === 206 && bytes <= MAX_BYTES ? bytes : 0);
    };
    xhr.send();
    return xhr;
}
