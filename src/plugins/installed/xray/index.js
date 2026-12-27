/**
 * ============================================================================
 * Litefin - X-Ray Plugin
 * ============================================================================
 * Lists who is in the current scene while the player controls are visible or
 * the video is paused. Needs the X-Ray server plugin, which recognises the
 * cast of films and episodes: https://github.com/jobinlawrance/jellyfin-xray
 *
 * Up on the remote goes into the list, from the bottom. A button in the player
 * controls turns the list on and off, which is remembered.
 * ============================================================================
 */

import './xray.css';
import { i18n } from '../../../utils/i18n.js';
import { api as jellyfinApi } from '../../../api/ApiClient.js';

const TICKS_PER_SECOND = 10000000;

// Also runs while paused, when the player sends no time updates but can still be moved to another scene.
const REFRESH_MS = 500;

// The X-Ray logo in one colour. The line through it only shows while the list is off.
const ICON = `
    <svg class="osd-icon xray-icon" viewBox="36 36 440 440" fill="none" stroke="currentColor" stroke-linecap="round">
        <path stroke-width="26" d="M56 152V116a60 60 0 0 1 60-60h36M360 56h36a60 60 0 0 1 60 60v36M456 360v36a60 60 0 0 1-60 60h-36M152 456h-36a60 60 0 0 1-60-60v-36"/>
        <path class="xray-blades" fill="currentColor" stroke="none" d="M164 256H88A168 168 0 0 1 172 110.5L210 176.3A92 92 0 0 0 164 256ZM302 176.3L340 110.5A168 168 0 0 1 424 256H348A92 92 0 0 0 302 176.3ZM302 335.7L340 401.5A168 168 0 0 1 172 401.5L210 335.7A92 92 0 0 0 302 335.7Z"/>
        <circle fill="currentColor" stroke="none" cx="256" cy="256" r="62"/>
        <path class="xray-slash" stroke-width="34" d="M84 428L428 84"/>
    </svg>`;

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
    _list: null,
    /** Whether the remote is in the list. @private */
    _browsing: false,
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

    /**
     * Gets the scenes of the title and adds the list and its button to the player.
     * @param {Object} item - Jellyfin media item
     * @param {import('../../PluginAPI.js').default} api
     * @param {number} playback - Value of _playback when the title started
     * @private
     */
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
            list: true,
            render: () => {
                this._panel = document.createElement('div');
                this._panel.className = 'xray-panel';
                this._add(this._panel, 'div', 'xray-heading', api.t('XRayInThisScene'));
                this._list = this._add(this._panel, 'div', 'xray-list');
                this._list.addEventListener('scroll', () => this._markMore());
                // The player changes the volume with the wheel
                this._list.addEventListener('wheel', (e) => e.stopPropagation());
                return this._panel;
            }
        });
        const button = api.addOSDButton({
            id: 'toggle',
            label: 'X-Ray',
            icon: ICON,
            onSelect: () => {
                api.getStorage().set('off', !this._isOff(api));
                this._setClass(button, 'xray-off', this._isOff(api));
                this._update(api);
            }
        });
        if (button) this._setClass(button, 'xray-off', this._isOff(api));
        this._timer = setInterval(() => this._update(api), REFRESH_MS);
        this._update(api);
    },

    /** Whether the viewer turned the list off, remembered on this device. @private */
    _isOff(api) {
        return api.getStorage().get('off') === 'true';
    },

    /** Brings the list in line with the position, the pause state and the remote. @private */
    _update(api) {
        const player = api.getPlayer();
        if (!player || !this._panel) return;
        const seconds = player.getCurrentPositionTicks() / TICKS_PER_SECOND;
        this._setClass(this._panel, 'is-paused', player.isPaused());

        // The list stays as it is while someone is in it, so that nobody moves away under the focus.
        const browsing = !!this._list.querySelector('.focused');
        this._setClass(this._panel, 'is-browsing', browsing);
        if (browsing !== this._browsing) {
            this._browsing = browsing;
            if (!browsing) this._list.scrollTop = 0;
        }
        if (browsing) return;

        const scene = this._data.Scenes.find((s) => seconds >= s.Start && seconds < s.End) || null;
        if (scene !== this._scene) {
            this._scene = scene;
            // Keeps the names while the panel fades out, also into a scene with nobody in it
            if (scene?.People?.length) this._render(scene);
        }

        api.setOSDWidgetVisible('people', !!scene && scene.People.length > 0 && !this._isOff(api));
        this._markMore();
    },

    /** Legacy engines ignore the second argument of classList.toggle(). @private */
    _setClass(el, name, on) {
        if (on) el.classList.add(name);
        else el.classList.remove(name);
    },

    /** Fades the end of a list that goes on. @private */
    _markMore() {
        if (!this._list) return;
        const rest = this._list.scrollHeight - this._list.clientHeight - this._list.scrollTop;
        this._setClass(this._list, 'has-more', rest > 4);
    },

    /**
     * Fills the list with the people of a scene.
     * @param {{ People: number[] }} scene - People are indexes into _data.People
     * @private
     */
    _render(scene) {
        const people = scene.People.map((index) => this._data.People[index]).filter(Boolean);
        this._list.textContent = '';
        people.forEach((person) => {
            const row = this._add(this._list, 'button', 'xray-person');
            row.addEventListener('focus', () => this._setClass(this._panel, 'is-browsing', true));
            const photo = this._add(row, 'span', 'xray-photo');
            if (person.Id) {
                const url = jellyfinApi.getImageUrl(person.Id, 'Primary', {
                    fillWidth: 200,
                    fillHeight: 250,
                    quality: 90
                });
                photo.style.backgroundImage = `url("${url}")`;
            }

            const text = this._add(row, 'span', 'xray-text');
            this._add(text, 'span', 'xray-name', person.Name);
            if (person.Role) this._add(text, 'span', 'xray-role', person.Role);
        });
        this._list.scrollTop = 0;
    },

    /** Creates an element and appends it to the parent. @private */
    _add(parent, tag, className, text = '') {
        const el = document.createElement(tag);
        el.className = className;
        el.textContent = text;
        parent.appendChild(el);
        return el;
    },

    /** The player removes the panel and the button itself. @private */
    _stop() {
        this._playback++;
        clearInterval(this._timer);
        this._timer = null;
        this._data = null;
        this._scene = null;
        this._panel = null;
        this._list = null;
        this._browsing = false;
    }
};
