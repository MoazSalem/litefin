/**
 * ============================================================================
 * Litefin - X-Ray Plugin
 * ============================================================================
 * Lists who is in the current scene while the player controls are visible or
 * the video is paused. Needs the X-Ray server plugin, which recognises the
 * cast of films and episodes: https://github.com/jobinlawrance/jellyfin-xray
 *
 * The panel only shows names. It has no buttons and never takes the focus of
 * the remote, so it works out its own visibility and stays out of the
 * auto-focus and stacking that PluginWidgetHost does for the skip buttons.
 * ============================================================================
 */

import './xray.css';
import { i18n } from '../../../utils/i18n.js';
import { api as jellyfinApi } from '../../../api/ApiClient.js';

const TICKS_PER_SECOND = 10000000;

// Also runs while paused, when the player sends no time updates but can still be moved to another scene.
const REFRESH_MS = 500;

// More would reach the controls, and a TV remote cannot scroll the panel.
const MAX_PEOPLE = 6;

export default {
    id: 'xray',
    name: 'X-Ray',
    version: '1.0.0',
    serverDependency: 'xray',

    /** Localized description shown in Settings → Plugins. */
    get description() {
        return i18n.t('XRayDescription');
    },

    /** Data of the title being played: { People, Scenes }. @private */
    _data: null,
    /** The scene in the panel. @private */
    _scene: null,
    /** @private */
    _panel: null,
    /** @private */
    _timer: null,
    /** Tells a late answer for an earlier title from the current one. @private */
    _playback: 0,

    init(api) {
        api.log.info('X-Ray plugin initialized');
    },

    /**
     * Returns before the data has arrived, because the plugins after this one wait for it.
     * @param {Object} item - Jellyfin media item
     * @param {import('../../PluginAPI.js').default} api
     */
    onPlayerStart(item, api) {
        this._stop();
        if (!item || (item.Type !== 'Movie' && item.Type !== 'Episode')) return;
        this._load(item, api, this._playback);
    },

    onPlayerStop() {
        this._stop();
    },

    destroy() {
        this._stop();
    },

    /** @private */
    async _load(item, api, playback) {
        // Each version of a title has its own data, and its media source has the version's ID.
        const source = api.getPlayer()?.getCurrentMediaSource?.();
        let data;
        try {
            data = await api.serverPlugins.call(`/XRay/Items/${source?.Id || item.Id}`);
        } catch (err) {
            // Most often a title that has not been analysed yet
            api.log.debug('No X-Ray data for this title', err?.message || err);
            return;
        }

        if (playback !== this._playback || !data?.Scenes?.length) return;
        this._data = data;
        api.addOSDWidget({
            id: 'people',
            render: () => {
                this._panel = document.createElement('div');
                this._panel.className = 'xray-panel';
                return this._panel;
            },
            // See the top of this file
            shouldShow: () => false
        });
        this._timer = setInterval(() => this._update(api), REFRESH_MS);
        this._update(api);
    },

    /** @private */
    _update(api) {
        const player = api.getPlayer();
        if (!player || !this._panel) return;
        const seconds = player.getCurrentPositionTicks() / TICKS_PER_SECOND;
        const scene = this._data.Scenes.find((s) => seconds >= s.Start && seconds < s.End) || null;
        if (scene !== this._scene) {
            this._scene = scene;
            // Keeps the names while the panel fades out
            if (scene) this._render(scene, api);
        }

        this._toggle('has-people', !!scene && scene.People.length > 0);
        this._toggle('is-paused', player.isPaused());
    },

    /** Legacy engines ignore the second argument of classList.toggle(). @private */
    _toggle(name, on) {
        if (on) this._panel.classList.add(name);
        else this._panel.classList.remove(name);
    },

    /** @private */
    _render(scene, api) {
        const people = scene.People.map((index) => this._data.People[index]).filter(Boolean);
        this._panel.textContent = '';
        this._add(this._panel, 'xray-heading', api.t('XRayInThisScene'));
        people.slice(0, MAX_PEOPLE).forEach((person) => {
            const row = this._add(this._panel, 'xray-person');
            const photo = this._add(row, 'xray-photo');
            if (person.Id) {
                const url = jellyfinApi.getImageUrl(person.Id, 'Primary', {
                    fillWidth: 120,
                    fillHeight: 150,
                    quality: 90
                });
                photo.style.backgroundImage = `url("${url}")`;
            }

            const text = this._add(row, 'xray-text');
            this._add(text, 'xray-name', person.Name);
            if (person.Role) this._add(text, 'xray-role', person.Role);
        });
        if (people.length > MAX_PEOPLE) {
            this._add(this._panel, 'xray-more', api.t('XRayMorePeople', [people.length - MAX_PEOPLE]));
        }
    },

    /** @private */
    _add(parent, className, text = '') {
        const el = document.createElement('div');
        el.className = className;
        el.textContent = text;
        parent.appendChild(el);
        return el;
    },

    /** The player removes the panel itself. @private */
    _stop() {
        this._playback++;
        clearInterval(this._timer);
        this._timer = null;
        this._data = null;
        this._scene = null;
        this._panel = null;
    }
};
