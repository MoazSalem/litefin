import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise both the page's hand-off and the shared playback implementation without booting the app.
export function detailsPlayback(deps) {
    const playback = readFileSync(new URL('../../src/core/MediaPlayback.js', import.meta.url), 'utf8')
        .replace(/^import .*;/gm, '')
        .replace(/^export (default )?/gm, '');
    const page = readFileSync(new URL('../../src/pages/DetailsPage.js', import.meta.url), 'utf8');
    const methods = page.slice(
        page.indexOf('    _playback() {'),
        page.indexOf('    /**', page.indexOf('    _play(options) {'))
    );
    return vm.runInNewContext(
        playback +
            '\nclass Details {\n' +
            methods +
            '}\n' +
            '({ _playback: Details.prototype._playback, _play: Details.prototype._play })',
        {
            logger: { create: () => ({}) },
            ...deps
        }
    );
}
