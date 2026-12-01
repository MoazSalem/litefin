/**
 * ============================================================================
 * Litefin - CompositorKeepAwake
 * ============================================================================
 * Keeps the browser's compositor producing frames while the user navigates.
 *
 * When nothing moves, Chromium stops producing frames. The first frames after
 * it wakes up miss their display refresh, so every camera glide that starts
 * from rest showed 2-3 repeated frames at its start (measured on a Samsung
 * Tizen 9 TV: a move started every 1.2 s repeated 6-19% of its frames; with a
 * tiny animation keeping the compositor awake 2%, the TV's idle floor. In the
 * app: Home sideways 13.6% -> 5.5%, "Swap throttled" 280 -> 9).
 *
 * A 2 px, nearly transparent element moves by one pixel on the compositor. It
 * runs from app start and every key press until KEEP_AWAKE_MS without input, never on
 * the player (video frames must not be held up by UI frames), and stops while
 * the app is hidden. pref:compositorKeepAwake=false turns it off.
 * ============================================================================
 */
import { eventBus } from '../core/EventBus.js';
import { storage } from '../utils/StorageService.js';

// The first press after the keep-awake stopped stutters again (seen on the TV after
// 30 s), so it lasts long; a TV is mains powered and the frames are tiny.
const KEEP_AWAKE_MS = 10 * 60 * 1000;

class CompositorKeepAwake {
    constructor() {
        this._el = null;
        this._anim = null;
        this._idleTimer = null;
        this._started = false;
        this._route = '';
        this._onKey = () => this._poke();
        this._onVisibility = () => {
            if (document.hidden) this._stop();
            else this._poke();
        };
    }

    /** Begin listening for input (call once at app start). */
    start() {
        if (this._started || typeof document === 'undefined') return;
        if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return;
        this._started = true;
        document.addEventListener('keydown', this._onKey, true);
        document.addEventListener('visibilitychange', this._onVisibility);
        eventBus.on('router:navigate', (e) => {
            this._route = (e && e.path) || '';
            if (this._isPlayer()) this._stop();
            else this._poke();
        });
        this._poke();
    }

    _isPlayer() {
        return /^\/?player/.test(this._route) || /^#\/player/.test(location.hash || '');
    }

    _poke() {
        if (
            storage.getItem('pref:compositorKeepAwake') === 'false' ||
            this._isPlayer() ||
            document.hidden ||
            !document.body
        ) {
            this._stop();
            return;
        }
        if (!this._anim) this._run();
        clearTimeout(this._idleTimer);
        this._idleTimer = setTimeout(() => this._stop(), KEEP_AWAKE_MS);
    }

    _run() {
        if (!this._el) {
            const el = document.createElement('div');
            el.setAttribute('aria-hidden', 'true');
            el.style.cssText =
                'position:fixed;left:0;top:0;width:2px;height:2px;pointer-events:none;' +
                'z-index:2147483647;will-change:transform;background:rgba(0,0,0,0.01)';
            this._el = el;
        }
        if (!this._el.isConnected) document.body.appendChild(this._el);
        try {
            this._anim = this._el.animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(1px)' }], {
                duration: 1000,
                iterations: Infinity,
                direction: 'alternate'
            });
        } catch (_) {
            this._anim = null;
        }
    }

    _stop() {
        clearTimeout(this._idleTimer);
        this._idleTimer = null;
        if (this._anim) {
            try {
                this._anim.cancel();
            } catch (_) {
                // Already gone
            }
            this._anim = null;
        }
        if (this._el && this._el.isConnected) this._el.remove();
    }
}

export const compositorKeepAwake = new CompositorKeepAwake();
export default compositorKeepAwake;
