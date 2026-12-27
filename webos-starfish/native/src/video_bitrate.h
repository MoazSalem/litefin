/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef STARFISH_VIDEO_BITRATE_H
#define STARFISH_VIDEO_BITRATE_H

#include <stdint.h>

#define VIDEO_BITRATE_WINDOW_NS INT64_C(3000000000)

typedef struct {
    int64_t start_ns, latest_ns;
    uint64_t bytes, bits_per_second;
} VideoBitrate;

static inline void video_bitrate_reset(VideoBitrate *meter) {
    *meter = (VideoBitrate){0};
}

/*
 * Count accepted, post-filter video payload, not input/container bytes or
 * elapsed wall time. Use the demuxer's pacing timestamp (DTS, or PTS if
 * missing), so decoder buffering, pauses and reader speed do not affect it.
 * Small backwards timestamps may occur with reordered PTS.
 * Return the latest completed ~3-second media-time sample, or 0 until ready.
 */
static inline uint64_t video_bitrate_accept(VideoBitrate *meter, uint64_t bytes, int64_t pace_ns) {
    if (!bytes || pace_ns < 0) return meter->bits_per_second;
    if (meter->bytes && ((pace_ns < meter->latest_ns && meter->latest_ns - pace_ns > INT64_C(1000000000)) ||
                         (pace_ns > meter->latest_ns && pace_ns - meter->latest_ns > INT64_C(5000000000)))) {
        video_bitrate_reset(meter);
    }
    if (!meter->bytes) {
        meter->start_ns = meter->latest_ns = pace_ns;
    } else if (pace_ns > meter->latest_ns) {
        meter->latest_ns = pace_ns;
        int64_t elapsed_ns = pace_ns - meter->start_ns;
        if (elapsed_ns >= VIDEO_BITRATE_WINDOW_NS) {
            // The boundary packet belongs to the next sample.
            meter->bits_per_second = (uint64_t)((double)meter->bytes * 8000000000.0 / (double)elapsed_ns + 0.5);
            meter->start_ns = pace_ns;
            meter->bytes = 0;
        }
    }
    meter->bytes += bytes;
    return meter->bits_per_second;
}
#endif
