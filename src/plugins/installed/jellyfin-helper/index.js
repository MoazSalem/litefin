/**
 * ============================================================================
 * Litefin - JellyfinHelper Discovery Plugin
 * ============================================================================
 * Settings → Plugins entry for the JellyfinHelper server plugin
 * (JellyPlugins/jellyfin-helper). When installed on the server with user
 * Discovery access enabled, exposes the Discovery sidebar item and page.
 * ============================================================================
 */

import { i18n } from '../../../utils/i18n.js';
import { jellyfinHelper } from '../../../api/jellyfinHelperClient.js';

export default {
    id: 'jellyfin-helper',
    name: 'JellyfinHelper Discovery',
    version: '1.0.0',
    serverDependency: 'jellyfin-helper',
    defaultEnabled: false,

    /** Localized description shown in Settings → Plugins. */
    get description() {
        return i18n.t('JellyfinHelperPluginDescription');
    },

    async init(api) {
        // Trigger availability probe so Sidebar receives jellyfinHelper:statusResolved
        jellyfinHelper.checkAvailability().catch((err) => {
            api.log.debug('JellyfinHelper availability check skipped', err?.message || err);
        });
    },

    destroy() {
        jellyfinHelper.reset();
    }
};
