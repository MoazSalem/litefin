import { logger } from '../../utils/Logger.js';

const log = logger.create('PlaybackTiming');

// One timeline per user request or episode transition. Only log identifiers,
// stages and durations, never a stream URL, headers or a session token.
export class PlaybackTiming {
    constructor(itemId, origin, started = Date.now()) {
        this.itemId = itemId;
        this.origin = origin;
        this.started = started;
        this.marks = {};
    }

    mark(stage) {
        if (this.marks[stage] !== undefined) return;
        const elapsed = Date.now() - this.started;
        this.marks[stage] = elapsed;
        const source = this.marks.source;
        const delta = source === undefined || stage === 'source' ? '' : ` source+${elapsed - source}ms`;
        log.info(`[Timing] ${this.origin} item=${this.itemId} ${stage} +${elapsed}ms${delta}`);
    }

    source(video) {
        this.mark('source');
        this.cancelFrame();
        if (typeof video?.requestVideoFrameCallback !== 'function') return;
        try {
            this.video = video;
            this.frame = video.requestVideoFrameCallback(() => {
                if (this.video !== video) return;
                this.video = null;
                this.mark('firstFrame');
            });
        } catch (_) {
            this.video = null;
        }
    }

    cancelFrame() {
        const video = this.video;
        this.video = null;
        video?.cancelVideoFrameCallback?.(this.frame);
    }
}
