import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise both the page's hand-off and the shared playback implementation without booting the app.
export function detailsPlayback(deps) {
    const playback = readFileSync(new URL('../../src/core/MediaPlayback.js', import.meta.url), 'utf8')
        .replace(/^import .*;/gm, '')
        .replace(/^export (default )?/gm, '');
    const actions = readFileSync(new URL('../../src/pages/details/jellyfin/DetailsPlayback.js', import.meta.url), 'utf8')
        .replace(/^import .*;/gm, '')
        .replace(/^export /gm, '');
    return vm.runInNewContext(playback + '\n' + actions + '\nDetailsPlayback', {
        logger: { create: () => ({}) },
        ...deps
    });
}
