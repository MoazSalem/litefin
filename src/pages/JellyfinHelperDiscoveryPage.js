/**
 * ============================================================================
 * Litefin - JellyfinHelper Discovery Page
 * ============================================================================
 * Native discovery view backed by JellyfinHelper's /JellyfinHelper/Discovery/My
 * endpoints:
 *   - For You (personalized Seerr Discovery)
 *   - Trakt (personalized Trakt recommendations)
 *   - Trakt Trending (global Trakt trending scored for the user)
 *
 * Supports TV D-Pad navigation via FocusManager, impression reporting,
 * user-scoped Seerr requests (with optional quality profile selection),
 * recommendation dismissal, and optional deep-linking into SeerrDetailsPage.
 * ============================================================================
 */

import '../styles/jellyfin-helper-discovery.css';

import Page from './Page.js';
import { jellyfinHelper } from '../api/jellyfinHelperClient.js';
import { seerr } from '../api/seerrClient.js';
import { focusManager } from '../ui/FocusManager.js';
import { router } from '../core/Router.js';
import { toast } from '../ui/Toast.js';
import { logger } from '../utils/Logger.js';
import { i18n } from '../utils/i18n.js';
import { escapeHtml } from '../utils/Utils.js';

const log = logger.create('JellyfinHelperDiscoveryPage');

const TABS = [
    { id: 'for-you', labelKey: 'JellyfinHelperTabForYou', fallback: 'For You' },
    { id: 'trakt', labelKey: 'JellyfinHelperTabTrakt', fallback: 'Trakt' },
    { id: 'trakt-trending', labelKey: 'JellyfinHelperTabTraktTrending', fallback: 'Trakt Trending' }
];

class JellyfinHelperDiscoveryPage extends Page {
    constructor() {
        super();
        this._isAsyncPage = true;
        this._activeTab = 'for-you';
        this._traktDisabled = false;
        this._discoveryDisabled = false;

        // Per-tab cached payloads: { result, linked?, error? }
        this._tabState = new Map();
        this._seerrDirectAvailable = false;
        this._modalBackdrop = null;
        this._previousFocusEl = null;
    }

    render() {
        return `
            <div class="page jfh-discovery-page">
                <main class="page-content jfh-discovery-content">
                    <header class="jfh-header">
                        <h1 class="jfh-title">${escapeHtml(i18n.t('JellyfinHelperDiscoveryTitle') || 'Discovery')}</h1>
                        <div class="jfh-tabs" id="jfh-tabs" role="tablist">
                            ${TABS.map(
                                (tab) => `
                                <button
                                    type="button"
                                    class="jfh-tab-btn${tab.id === this._activeTab ? ' active' : ''}"
                                    data-tab="${tab.id}"
                                    role="tab"
                                    tabindex="0"
                                >
                                    ${escapeHtml(i18n.t(tab.labelKey) || tab.fallback)}
                                </button>
                            `
                            ).join('')}
                        </div>
                    </header>

                    <div id="jfh-body"></div>
                </main>
            </div>
        `;
    }

    async onInit() {
        this.title = i18n.t('JellyfinHelperDiscoveryTitle') || 'Discovery';

        // Check if Litefin's direct Seerr integration is also configured for optional detail links
        seerr
            .isAvailable()
            .then((ok) => {
                this._seerrDirectAvailable = Boolean(ok);
            })
            .catch(() => {
                this._seerrDirectAvailable = false;
            });

        this._bindEvents();
        this._registerTabFocus();

        // Pre-probe Trakt in parallel so disabled Trakt tabs are hidden immediately
        // without requiring the user to click them first; if enabled, the response is cached.
        this._probeTraktAvailability();

        // Preload JellyfinHelper translations (e.g. reasonHighlyRated) alongside initial data
        await Promise.all([jellyfinHelper.getTranslations(), this._loadTab(this._activeTab)]);
        this.markReady();
    }

    onDestroyed() {
        this._closeModal();
        focusManager.unregister('jfh-tabs');
        focusManager.unregister('jfh-grid');
        focusManager.unregister('jfh-modal');
    }

    _bindEvents() {
        const tabsEl = this.$('#jfh-tabs');
        if (tabsEl) {
            tabsEl.addEventListener('click', (e) => {
                const btn = e.target.closest('.jfh-tab-btn');
                if (!btn) return;
                const tabId = btn.dataset.tab;
                if (tabId && tabId !== this._activeTab) {
                    this._switchTab(tabId);
                }
            });
        }

        const bodyEl = this.$('#jfh-body');
        if (bodyEl) {
            bodyEl.addEventListener('click', (e) => {
                const card = e.target.closest('.jfh-card');
                if (!card) return;
                const index = Number(card.dataset.index);
                const payload = this._tabState.get(this._activeTab);
                const item = payload?.result?.recommendations?.[index];
                if (item) {
                    this._openItemModal(item, card);
                }
            });
        }
    }

    _registerTabFocus() {
        const tabsEl = this.$('#jfh-tabs');
        if (!tabsEl) return;

        focusManager.register('jfh-tabs', tabsEl, {
            selector: '.jfh-tab-btn:not(.hidden)',
            layout: 'horizontal',
            leaveDown: 'jfh-grid',
            leaveLeft: 'sidebar'
        });
    }

    _registerGridFocus() {
        const gridEl = this.$('#jfh-grid');
        focusManager.unregister('jfh-grid');

        if (!gridEl) return;

        focusManager.register('jfh-grid', gridEl, {
            selector: '.jfh-card',
            layout: 'grid',
            leaveUp: 'jfh-tabs',
            leaveLeft: 'sidebar'
        });
    }

    async _switchTab(tabId) {
        if (this._discoveryDisabled) return;
        this._activeTab = tabId;

        const buttons = this.el.querySelectorAll('.jfh-tab-btn');
        buttons.forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.tab === tabId);
        });

        await this._loadTab(tabId);
    }

    async _loadTab(tabId) {
        this.setLoading(true);
        const bodyEl = this.$('#jfh-body');

        try {
            let state = this._tabState.get(tabId);
            if (!state) {
                if (tabId === 'for-you') {
                    const result = await jellyfinHelper.getForYou();
                    state = { result };
                } else if (tabId === 'trakt') {
                    const res = await jellyfinHelper.getTraktPersonal();
                    if (res.disabled) {
                        this._traktDisabled = true;
                        this._hideTraktTabs();
                        await this._switchTab('for-you');
                        return;
                    }
                    state = { linked: res.linked, result: res.result };
                } else if (tabId === 'trakt-trending') {
                    const res = await jellyfinHelper.getTraktTrending();
                    if (res.disabled) {
                        this._traktDisabled = true;
                        this._hideTraktTabs();
                        await this._switchTab('for-you');
                        return;
                    }
                    state = { result: res.result };
                }
                this._tabState.set(tabId, state);
            }

            if (this._isDestroyed || this._activeTab !== tabId || !bodyEl) return;
            this._renderTabContent(tabId, state, bodyEl);
        } catch (err) {
            log.warn(`Failed to load JellyfinHelper tab '${tabId}'`, err);
            if (!this._isDestroyed && this._activeTab === tabId && bodyEl) {
                const isForbidden = err?.status === 403;
                if (isForbidden) {
                    // Hide tab bar when Discovery access is disabled so user cannot trigger repeated 403s
                    this._discoveryDisabled = true;
                    const tabsEl = this.$('#jfh-tabs');
                    if (tabsEl) tabsEl.style.display = 'none';
                    focusManager.unregister('jfh-tabs');
                }
                this._renderStateMessage(
                    bodyEl,
                    isForbidden
                        ? i18n.t('JellyfinHelperAccessDisabledTitle') || 'Discovery Disabled'
                        : i18n.t('JellyfinHelperLoadErrorTitle') || 'Unable to Load Recommendations',
                    isForbidden
                        ? `${err?.message || 'Discovery user access is disabled by the administrator.'} Enable user Discovery access in Jellyfin Helper plugin settings.`
                        : err?.message || i18n.t('JellyfinHelperLoadErrorDesc') || 'Please try again later.'
                );
            }
        } finally {
            if (this._activeTab === tabId) {
                this.setLoading(false);
            }
        }
    }

    _hideTraktTabs() {
        this.el.querySelectorAll('.jfh-tab-btn[data-tab^="trakt"]').forEach((btn) => {
            btn.classList.add('hidden');
        });
        focusManager.invalidateCache('jfh-tabs');
    }

    async _probeTraktAvailability() {
        try {
            const res = await jellyfinHelper.getTraktPersonal();
            if (this._isDestroyed) return;
            if (res.disabled) {
                this._traktDisabled = true;
                this._hideTraktTabs();
            } else {
                // Cache the preloaded Trakt payload and warm Trakt Trending in the background
                this._tabState.set('trakt', { linked: res.linked, result: res.result });
                jellyfinHelper
                    .getTraktTrending()
                    .then((trendingRes) => {
                        if (!this._isDestroyed && !trendingRes.disabled) {
                            this._tabState.set('trakt-trending', { result: trendingRes.result });
                        }
                    })
                    .catch(() => {});
            }
        } catch (err) {
            // 403 global Discovery disabled is already handled by _loadTab('for-you');
            // ignore transient errors during background Trakt pre-probe.
            log.debug('Trakt availability pre-probe skipped', err?.message || err);
        }
    }

    _renderTabContent(tabId, state, bodyEl) {
        // Handle unlinked Trakt account explicitly
        if (tabId === 'trakt' && state.linked === false) {
            this._renderStateMessage(
                bodyEl,
                i18n.t('JellyfinHelperTraktNotLinkedTitle') || 'Trakt Not Linked',
                i18n.t('JellyfinHelperTraktNotLinkedDesc') ||
                    'Link your Trakt account in Jellyfin’s official Trakt plugin settings to see personalized Trakt recommendations.'
            );
            this._registerGridFocus();
            return;
        }

        const result = state.result;
        const items = result?.recommendations || [];

        if (items.length === 0) {
            this._renderStateMessage(
                bodyEl,
                i18n.t('JellyfinHelperEmptyTitle') || 'No Recommendations Right Now',
                i18n.t('JellyfinHelperEmptyDesc') || 'Check back after your server refreshes recommendations.'
            );
            this._registerGridFocus();
            return;
        }

        bodyEl.innerHTML = `
            <div class="jfh-grid" id="jfh-grid">
                ${items.map((item, idx) => this._renderCard(item, idx)).join('')}
            </div>
        `;

        this._registerGridFocus();

        // Report visible impressions once per delivered batch
        if (result?.deliveryId) {
            jellyfinHelper.recordImpressions(result.deliveryId, items);
        }
    }

    _renderCard(item, index) {
        const posterUrl = jellyfinHelper.getPosterUrl(item.posterPath, 'w342');
        const typeLabel = item.mediaType === 'tv' ? i18n.t('Series') || 'TV' : i18n.t('Movie') || 'Movie';
        const metaParts = [];
        if (item.year) metaParts.push(String(item.year));
        if (item.genres?.length) metaParts.push(item.genres.slice(0, 2).join(', '));

        const reasonText = jellyfinHelper.resolveReason(item.reasonKey, item.reason, item.relatedInfo);

        return `
            <div class="jfh-card" role="button" data-index="${index}" tabindex="0">
                <div class="jfh-card-poster-wrap">
                    ${
                        posterUrl
                            ? `<img class="jfh-card-poster" src="${escapeHtml(posterUrl)}" alt="${escapeHtml(item.title)}" loading="lazy" />`
                            : `<div class="jfh-card-poster-fallback">${escapeHtml(item.title)}</div>`
                    }
                    <div class="jfh-card-badges">
                        <span class="jfh-badge">${escapeHtml(typeLabel)}</span>
                        ${
                            item.alreadyRequested
                                ? `<span class="jfh-badge jfh-badge-requested">${escapeHtml(i18n.t('Requested') || 'Requested')}</span>`
                                : ''
                        }
                    </div>
                </div>
                <div class="jfh-card-body">
                    <div class="jfh-card-title">${escapeHtml(item.title)}</div>
                    ${metaParts.length ? `<div class="jfh-card-meta">${escapeHtml(metaParts.join(' • '))}</div>` : ''}
                    ${reasonText ? `<div class="jfh-card-reason">${escapeHtml(reasonText)}</div>` : ''}
                </div>
            </div>
        `;
    }

    _renderStateMessage(container, title, description) {
        container.innerHTML = `
            <div class="jfh-state-box">
                <h2 class="jfh-state-title">${escapeHtml(title)}</h2>
                <p class="jfh-state-desc">${escapeHtml(description)}</p>
            </div>
        `;
    }

    async _openItemModal(item, triggerEl) {
        this._closeModal();
        this._previousFocusEl = triggerEl || document.activeElement;

        const posterUrl = jellyfinHelper.getPosterUrl(item.posterPath, 'w342');
        const typeLabel = item.mediaType === 'tv' ? i18n.t('Series') || 'TV' : i18n.t('Movie') || 'Movie';
        const meta = [typeLabel, item.year ? String(item.year) : '', ...(item.genres || []).slice(0, 3)]
            .filter(Boolean)
            .join(' • ');

        const backdrop = document.createElement('div');
        backdrop.className = 'jfh-modal-backdrop';
        backdrop.id = 'jfh-action-modal';
        backdrop.innerHTML = `
            <div class="jfh-modal-card" role="dialog" aria-modal="true">
                <div class="jfh-modal-top">
                    ${
                        posterUrl
                            ? `<img class="jfh-modal-poster" src="${escapeHtml(posterUrl)}" alt="${escapeHtml(item.title)}" />`
                            : ''
                    }
                    <div class="jfh-modal-info">
                        <h2 class="jfh-modal-title">${escapeHtml(item.title)}</h2>
                        <div class="jfh-modal-sub">${escapeHtml(meta)}</div>
                        ${
                            jellyfinHelper.resolveReason(item.reasonKey, item.reason, item.relatedInfo)
                                ? `<div class="jfh-modal-reason">${escapeHtml(jellyfinHelper.resolveReason(item.reasonKey, item.reason, item.relatedInfo))}</div>`
                                : ''
                        }
                        ${item.overview ? `<p class="jfh-modal-overview">${escapeHtml(item.overview)}</p>` : ''}
                    </div>
                </div>
                <div class="jfh-modal-profile-row" id="jfh-profile-row" style="display: none;">
                    <label class="jfh-modal-profile-label" for="jfh-profile-select">
                        ${escapeHtml(i18n.t('QualityProfile') || 'Quality Profile')}
                    </label>
                    <select class="jfh-modal-select" id="jfh-profile-select"></select>
                </div>
                <div class="jfh-modal-actions">
                    <button type="button" class="jfh-btn jfh-btn-danger" id="jfh-btn-dismiss">
                        ${escapeHtml(i18n.t('JellyfinHelperDismiss') || 'Dismiss')}
                    </button>
                    ${
                        this._seerrDirectAvailable
                            ? `<button type="button" class="jfh-btn jfh-btn-secondary" id="jfh-btn-seerr">
                                ${escapeHtml(i18n.t('ViewDetails') || 'Details')}
                               </button>`
                            : ''
                    }
                    <button
                        type="button"
                        class="jfh-btn jfh-btn-primary"
                        id="jfh-btn-request"
                        ${item.alreadyRequested ? 'disabled' : ''}
                    >
                        ${escapeHtml(
                            item.alreadyRequested
                                ? i18n.t('Requested') || 'Requested'
                                : i18n.t('Request') || 'Request'
                        )}
                    </button>
                    <button type="button" class="jfh-btn jfh-btn-secondary" id="jfh-btn-close">
                        ${escapeHtml(i18n.t('Close') || 'Close')}
                    </button>
                </div>
            </div>
        `;

        document.body.appendChild(backdrop);
        this._modalBackdrop = backdrop;

        // Close on backdrop click or Escape
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) this._closeModal();
        });

        const requestBtn = backdrop.querySelector('#jfh-btn-request');
        const dismissBtn = backdrop.querySelector('#jfh-btn-dismiss');
        const seerrBtn = backdrop.querySelector('#jfh-btn-seerr');
        const closeBtn = backdrop.querySelector('#jfh-btn-close');
        const profileRow = backdrop.querySelector('#jfh-profile-row');
        const profileSelect = backdrop.querySelector('#jfh-profile-select');

        let loadedProfiles = [];
        if (!item.alreadyRequested) {
            const serviceType = item.mediaType === 'tv' ? 'sonarr' : 'radarr';
            jellyfinHelper
                .getRequestPermissions(serviceType, item.mediaType)
                .then((perm) => {
                    if (!this._modalBackdrop) return;
                    if (!perm.canRequest) {
                        requestBtn.disabled = true;
                        requestBtn.title = perm.deniedReason || '';
                        return;
                    }
                    if (perm.canSelectQualityProfile && perm.profiles.length > 1) {
                        loadedProfiles = perm.profiles;
                        profileSelect.innerHTML = perm.profiles
                            .map(
                                (p, i) => `
                                <option value="${i}" ${p.isDefault ? 'selected' : ''}>
                                    ${escapeHtml(`${p.profileName}${p.serverName ? ` (${p.serverName})` : ''}`)}
                                </option>
                            `
                            )
                            .join('');
                        profileRow.style.display = '';
                    }
                })
                .catch((err) => {
                    log.debug('Could not preload request permissions', err?.message || err);
                });
        }

        requestBtn.addEventListener('click', async () => {
            requestBtn.disabled = true;
            const currentDeliveryId = this._tabState.get(this._activeTab)?.result?.deliveryId || null;
            const selectedProfile =
                loadedProfiles.length > 0 ? loadedProfiles[Number(profileSelect.value)] || null : null;

            try {
                const res = await jellyfinHelper.submitRequest({
                    deliveryId: currentDeliveryId,
                    tmdbId: item.tmdbId,
                    mediaType: item.mediaType,
                    serverId: selectedProfile?.serverId ?? null,
                    profileId: selectedProfile?.profileId ?? null,
                    rootFolder: selectedProfile?.rootFolder ?? null
                });

                if (res.success) {
                    item.alreadyRequested = true;
                    toast.show(res.message || i18n.t('RequestSubmitted') || 'Request submitted');
                    this._closeModal();
                    // Re-render active tab so the Requested badge updates immediately
                    const bodyEl = this.$('#jfh-body');
                    const state = this._tabState.get(this._activeTab);
                    if (bodyEl && state) this._renderTabContent(this._activeTab, state, bodyEl);
                } else {
                    toast.show(res.message || i18n.t('RequestFailed') || 'Request failed');
                    requestBtn.disabled = false;
                }
            } catch (err) {
                toast.show(err?.message || i18n.t('RequestFailed') || 'Request failed');
                requestBtn.disabled = false;
            }
        });

        dismissBtn.addEventListener('click', async () => {
            dismissBtn.disabled = true;
            const state = this._tabState.get(this._activeTab);
            const currentDeliveryId = state?.result?.deliveryId || null;

            try {
                await jellyfinHelper.dismissItem({
                    deliveryId: currentDeliveryId,
                    tmdbId: item.tmdbId,
                    mediaType: item.mediaType
                });
                if (state?.result?.recommendations) {
                    state.result.recommendations = state.result.recommendations.filter(
                        (r) => !(r.tmdbId === item.tmdbId && r.mediaType === item.mediaType)
                    );
                }
                toast.show(i18n.t('JellyfinHelperDismissed') || 'Recommendation dismissed');
                this._closeModal();
                const bodyEl = this.$('#jfh-body');
                if (bodyEl && state) this._renderTabContent(this._activeTab, state, bodyEl);
            } catch (err) {
                toast.show(err?.message || i18n.t('Error') || 'Action failed');
                dismissBtn.disabled = false;
            }
        });

        if (seerrBtn) {
            seerrBtn.addEventListener('click', () => {
                this._closeModal();
                router.navigate(`/seerr/${item.mediaType}/${item.tmdbId}`);
            });
        }

        closeBtn.addEventListener('click', () => this._closeModal());

        const actionsEl = backdrop.querySelector('.jfh-modal-actions');
        focusManager.register('jfh-modal', actionsEl, {
            selector: 'button:not(:disabled)',
            layout: 'horizontal'
        });
        focusManager.setActiveSection('jfh-modal');
    }

    _closeModal() {
        focusManager.unregister('jfh-modal');
        if (this._modalBackdrop) {
            this._modalBackdrop.remove();
            this._modalBackdrop = null;
        }
        if (this._previousFocusEl && this._previousFocusEl.isConnected) {
            focusManager.focusElement(this._previousFocusEl);
        }
        this._previousFocusEl = null;
    }

    onBack() {
        if (this._modalBackdrop) {
            this._closeModal();
            return true;
        }
        return false;
    }
}

export default JellyfinHelperDiscoveryPage;
