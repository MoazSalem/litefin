/**
 * ============================================================================
 * Delegated media actions for pages with virtual rows and grids.
 * ============================================================================
 */
import { focusManager } from './FocusManager.js';
import { platformInfo } from '../utils/PlatformInfo.js';
import { storage } from '../utils/StorageService.js';
import { logger } from '../utils/Logger.js';
import { router } from '../core/Router.js';
import { eventBus } from '../core/EventBus.js';
import { i18n } from '../utils/i18n.js';
import CardRenderer from '../utils/CardRenderer.js';

const log = logger.create('MediaCardActions');
const contextActions = new WeakMap();
const EXCLUDED_TYPES = new Set([
    'Person',
    'Artist',
    'MusicArtist',
    'AlbumArtist',
    'CollectionFolder',
    'UserView',
    'Folder',
    'Genre',
    'Studio',
    'Year',
    'PhotoAlbum',
    'MusicGenre'
]);

/** Handle native context menus before they reach page or card listeners. */
export function bindMediaCardContextMenu(target = window) {
    let press = null;
    const rememberPress = (event) => {
        const card = event.button === 2 ? event.target.closest?.('.media-card') : null;
        press = card ? { card, itemId: card.dataset.itemId, x: event.clientX, y: event.clientY } : null;
    };
    const clearPress = () => {
        press = null;
    };
    const openContextMenu = (event) => {
        // Windows can emit contextmenu on release, after an expanding or virtual row moves the card.
        const origin =
            event.button === 2 && press && press.x === event.clientX && press.y === event.clientY ? press : null;
        clearPress();
        const card = origin?.card || event.target.closest?.('.media-card');
        if (!card) return;

        event.preventDefault();
        if (card.isConnected === false || (origin && card.dataset.itemId !== origin.itemId)) return;
        contextActions.get(card.closest('[data-media-actions]'))?.(event, card);
    };
    target.addEventListener('mousedown', rememberPress, true);
    target.addEventListener('blur', clearPress);
    target.addEventListener('contextmenu', openContextMenu, true);
}

/** Look up the current item at activation time. Virtual grids recycle their DOM nodes. */
function findMediaItem(groups, id, mediaType) {
    for (const items of groups) {
        const item = items?.find(
            (entry) => entry && String(entry.Id) === id && (!mediaType || entry._mediaType === mediaType)
        );
        if (item) return item;
    }
    return null;
}

/**
 * Bind once to the stable page element. groups() returns the live item arrays
 * for both lookup and patching all copies of a card after a user-data change.
 */
export function bindMediaActions(
    page,
    { groups, accept, remember, refresh = () => router.reload(), afterUpdate, options = {} }
) {
    const root = page.el;
    root.setAttribute('data-media-actions', '');
    let opening = false;
    let suppressClick = null;

    const patch = (changed, action) => {
        CardRenderer.clearCache();
        for (const items of groups()) {
            if (!items) continue;
            for (const item of items) {
                if (item?.Id === changed.Id) item.UserData = { ...item.UserData, ...changed.UserData };
            }
        }
        root.querySelectorAll('.media-card[data-item-id]').forEach((card) => {
            if (card.dataset.itemId === String(changed.Id)) CardRenderer.patchCardUserData(card, changed);
        });
        return afterUpdate?.(changed, action);
    };

    const open = async (event, card = event.target.closest?.('.media-card[data-item-id]')) => {
        if (!card || card.disabled || card.closest('.modal-overlay')) return;
        const id = card.dataset.itemId;
        if (!id || (accept && !accept(card))) return;
        const item = findMediaItem(groups(), id, card.dataset.mediaType);
        if (!item || EXCLUDED_TYPES.has(item.Type) || item._isGenreCard || item._isNetworkCard || item._isStudioCard)
            return;
        if (item._tmdbId && !['movie', 'tv'].includes(item._mediaType)) return;

        // Claim before loading the chunk. Releasing OK must never open Details as well.
        if (event.type === 'card:longpress') event.preventDefault();
        event.stopPropagation();
        if (opening || page._actionDialog?.el || page._suspended) return;
        opening = true;
        try {
            focusManager.focusElement(card);
            const { default: MediaActionDialog } = await import('../components/MediaActionDialog.js');
            if (
                !page._isMounted ||
                page._suspended ||
                !root.contains(card) ||
                card.dataset.itemId !== id ||
                focusManager.getFocused() !== card
            )
                return;
            const section = focusManager.getActiveSection();
            const onNavigate = () => {
                if (storage.getItem('pref:disableFocusRestore') !== 'true') remember?.(card, section);
            };
            const reload = (itemId) => {
                if (!page._isMounted || page._suspended) return;
                CardRenderer.clearCache();
                return refresh(itemId);
            };
            page._actionDialog = new MediaActionDialog(page, item, {
                onNavigate,
                onUserData: patch,
                onRefresh: reload,
                onScan: reload,
                onDelete: reload,
                ...options
            });
            page._actionDialog.mount(document.body);
        } catch (err) {
            log.error('Could not open media actions', err);
            eventBus.emit('notify', { text: i18n.t('LabelFailed'), type: 'error' });
        } finally {
            opening = false;
        }
    };
    root.addEventListener('card:longpress', open);
    contextActions.set(root, open);

    // Row scrollers already own touch, drag and hold on web, desktop and Android.
    // Grids and TV mouse cursors need the same gesture without horizontal scrolling.
    const pointer = !!window.PointerEvent && !platformInfo.isWebOS && !platformInfo.isTizen;
    const down = pointer ? 'pointerdown' : 'mousedown';
    const up = pointer ? 'pointerup' : 'mouseup';
    const move = pointer ? 'pointermove' : 'mousemove';
    let timer;
    let press;
    const cancel = () => {
        clearTimeout(timer);
        press = null;
        window.removeEventListener(up, cancel, true);
        window.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('blur', cancel);
        window.removeEventListener(move, moved, true);
    };
    const moved = (event) => {
        if (Math.abs(event.clientX - press.x) > 10 || Math.abs(event.clientY - press.y) > 10) cancel();
    };
    const start = (event) => {
        suppressClick = null;
        if (press) cancel();
        if (event.button !== 0 || event.isPrimary === false) return;
        const card = event.target.closest('.media-card[data-item-id]');
        if (!card || (pointer && card.closest('.row-items'))) return;
        const itemId = card.dataset.itemId;
        press = { x: event.clientX, y: event.clientY };
        window.addEventListener(up, cancel, true);
        window.addEventListener('pointercancel', cancel, true);
        window.addEventListener('blur', cancel);
        window.addEventListener(move, moved, true);
        timer = setTimeout(() => {
            cancel();
            if (!page._isMounted || page._suspended || card.dataset.itemId !== itemId || !root.contains(card)) return;
            const hold = new CustomEvent('card:longpress', {
                bubbles: true,
                cancelable: true,
                detail: { card, itemId, pointerType: event.pointerType || 'mouse' }
            });
            if (!card.dispatchEvent(hold)) suppressClick = card;
        }, 500);
    };
    const blockRelease = (event) => {
        if (opening || page._actionDialog?.el || (event.detail && suppressClick?.contains(event.target))) {
            event.stopImmediatePropagation();
            event.preventDefault();
        }
        suppressClick = null;
    };
    root.addEventListener(down, start, true);
    root.addEventListener('click', blockRelease, true);
    page._subscriptions.push(() => {
        cancel();
        root.removeEventListener('card:longpress', open);
        contextActions.delete(root);
        root.removeEventListener(down, start, true);
        root.removeEventListener('click', blockRelease, true);
    });
}
