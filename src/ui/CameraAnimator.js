/**
 * ============================================================================
 * Litefin - CameraAnimator (compositor-driven scroll motion)
 * ============================================================================
 * Moves page and row content with Web Animations on `transform`, which the
 * browser runs on the compositor thread. The motion keeps going at full frame
 * rate while the main thread is busy with a focus change, a row render or an
 * image load — the work that made JS-driven scrolling (a requestAnimationFrame
 * loop writing scrollTop / scrollLeft / transforms) drop frames on every TV.
 *
 * ScrollController decides WHERE content goes and HOW it moves: it runs the
 * user's scroll engine (spring by default, or easing / chase / rail / fling)
 * offline, one step per 60 Hz frame, exactly like its requestAnimationFrame
 * loop would. This module plays that trajectory back as keyframes, so the
 * motion is the same as before — it just no longer depends on the main thread.
 *
 * Retargeting (a new key press mid-glide) continues from the position and
 * velocity the content will have when the new glide reaches the screen. The
 * glide only takes over after the main thread finishes the current frame, so
 * that moment is predicted with the measured start latency of recent glides;
 * this keeps a busy main thread from making the content skip back.
 * ============================================================================
 */

/** Trajectory sample spacing (ms): one 60 Hz frame. */
export const CAMERA_FRAME_MS = 1000 / 60;

// Start-latency estimate bounds (ms): time from glide() to the first compositor frame
const LATENCY_DEFAULT_MS = 20;
const LATENCY_MAX_MS = 120;

const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

// CSS linear() easing (Chromium 113+): a 2-keyframe animation that follows the sampled
// trajectory exactly. Creating an animation from ~40 transform keyframes cost a Samsung
// Tizen 9 TV 1.7 ms per element on every key press; 2 keyframes + linear() 0.3 ms.
const SUPPORTS_LINEAR_EASING =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('animation-timing-function', 'linear(0, 1)');

/**
 * The trajectory as a linear() easing between its first and last position, or null when
 * it cannot be one: no engine support, no movement, or a trajectory that overshoots or
 * turns back (those keep one keyframe per frame, so their motion stays exactly the same).
 * @param {number[]} xs
 * @returns {string|null}
 */
function trajectoryEasing(xs) {
    const n = xs.length;
    const span = xs[n - 1] - xs[0];
    if (!SUPPORTS_LINEAR_EASING || span === 0) return null;
    const stops = new Array(n);
    let prev = 0;
    for (let i = 0; i < n; i++) {
        const p = (xs[i] - xs[0]) / span;
        if (p < prev || p > 1) return null;
        prev = p;
        stops[i] = Math.round(p * 1e6) / 1e6;
    }
    stops[n - 1] = 1;
    return `linear(${stops.join(', ')})`;
}

/**
 * True when this engine can run the camera (Web Animations with Element.animate).
 * Chromium 36+ (every Tizen 3+ and webOS 3+ engine); not WebKit 538 (Tizen 2.x).
 * @returns {boolean}
 */
export function isCameraSupported() {
    return typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
}

/**
 * One moving thing (a page scroller or a row track) and its in-flight glide.
 */
export class CameraChannel {
    constructor() {
        this.xs = [0];
        this.vs = [0];
        this.animations = [];
        this.startTime = null; // timeline ms once the compositor started the glide
        this.predictedStart = 0;
        this.onFinish = null;
        this.keyframes = null; // of the current (or last) glide, for adopt()
        this.timing = null;
        // Owner-defined extras (engine parameters for velocity-continuous retargets)
        this.meta = null;
    }

    /** @returns {boolean} True while a glide is in flight */
    get active() {
        return this.animations.length > 0;
    }

    /** @returns {number} Final value of the current (or last) glide */
    get end() {
        return this.xs[this.xs.length - 1];
    }

    /**
     * Fractional trajectory index at time `t`.
     * @param {number} t
     * @returns {number}
     * @private
     */
    _index(t) {
        const start = this.startTime !== null ? this.startTime : this.predictedStart;
        const idx = (t - start) / CAMERA_FRAME_MS;
        return Math.max(0, Math.min(this.xs.length - 1, idx));
    }

    /**
     * Visual position and engine velocity at time `t` (performance.now() clock).
     * @param {number} [t]
     * @returns {{x: number, v: number, index: number}}
     */
    stateAt(t = now()) {
        if (!this.active) return { x: this.end, v: 0, index: this.xs.length - 1 };
        const idx = this._index(t);
        const i = Math.floor(idx);
        const f = idx - i;
        const x = i + 1 < this.xs.length ? this.xs[i] + (this.xs[i + 1] - this.xs[i]) * f : this.xs[i];
        return { x, v: this.vs[i] || 0, index: i };
    }

    /**
     * Let an element join the glide in flight, in step with the others (for an
     * element that only got a box mid-glide). No-op when idle.
     * @param {HTMLElement} el
     */
    adopt(el) {
        const lead = this.animations[0];
        if (!lead || !this.keyframes) return;
        try {
            const anim = el.animate(this.keyframes, this.timing);
            if (lead.startTime !== null) anim.startTime = lead.startTime;
            else anim.currentTime = lead.currentTime;
            this.animations.push(anim);
        } catch (_) {
            // Detached or unsupported element: it simply jumps
        }
    }

    /** Stop immediately; elements fall back to their static transform. */
    cancel() {
        const anims = this.animations;
        this.animations = [];
        for (let i = 0; i < anims.length; i++) {
            try {
                anims[i].onfinish = null;
                anims[i].cancel();
            } catch (_) {
                // Element may already be detached
            }
        }
    }
}

class CameraAnimator {
    constructor() {
        this._latency = LATENCY_DEFAULT_MS;
    }

    /**
     * Predicted delay (ms) between starting a glide and its first frame on screen.
     * @returns {number}
     */
    get latency() {
        return this._latency;
    }

    /**
     * Time at which a glide started now is expected to take effect.
     * @returns {number}
     */
    takeoverTime() {
        return now() + this._latency;
    }

    /**
     * Play a trajectory on a channel's elements.
     *
     * @param {CameraChannel} channel
     * @param {HTMLElement[]} elements - Elements that carry the transform
     * @param {number[]} xs - Positions, one per CAMERA_FRAME_MS (first = visible now)
     * @param {number[]} vs - Engine velocity per sample (for retargets)
     * @param {(x: number) => string} toTransform - Maps a position to a CSS transform
     * @param {() => void} [onFinish]
     */
    glide(channel, elements, xs, vs, toTransform, onFinish) {
        channel.cancel();
        const callTime = now();
        channel.xs = xs;
        channel.vs = vs;
        channel.startTime = null;
        channel.predictedStart = callTime + this._latency;
        channel.onFinish = onFinish || null;

        const finish = () => {
            const cb = channel.onFinish;
            channel.onFinish = null;
            if (cb) cb();
        };
        if (xs.length < 2) {
            finish();
            return;
        }

        const easing = trajectoryEasing(xs);
        let keyframes;
        if (easing) {
            keyframes = [{ transform: toTransform(xs[0]) }, { transform: toTransform(xs[xs.length - 1]) }];
        } else {
            keyframes = new Array(xs.length);
            for (let i = 0; i < xs.length; i++) keyframes[i] = { transform: toTransform(xs[i]) };
        }
        const timing = { duration: (xs.length - 1) * CAMERA_FRAME_MS, easing: easing || 'linear', fill: 'none' };
        channel.keyframes = keyframes;
        channel.timing = timing;
        const anims = [];
        for (let i = 0; i < elements.length; i++) {
            try {
                anims.push(elements[i].animate(keyframes, timing));
            } catch (_) {
                // Detached or unsupported element — it simply jumps
            }
        }
        channel.animations = anims;
        if (!anims.length) {
            finish();
            return;
        }

        const lead = anims[0];
        lead.onfinish = () => {
            if (channel.animations[0] !== lead) return;
            channel.animations = [];
            finish();
        };

        // Learn the real start latency (main-thread frame + commit) for the next prediction
        if (lead.ready && typeof lead.ready.then === 'function') {
            lead.ready.then(
                () => {
                    if (channel.animations[0] !== lead || lead.startTime === null) return;
                    channel.startTime = lead.startTime;
                    const measured = lead.startTime - callTime;
                    if (measured >= 0 && measured < LATENCY_MAX_MS) {
                        this._latency = this._latency * 0.7 + measured * 0.3;
                    }
                },
                () => {}
            );
        }
    }
}

export const cameraAnimator = new CameraAnimator();
export default cameraAnimator;
