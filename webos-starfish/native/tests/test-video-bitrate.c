/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "video_bitrate.h"
#include <assert.h>
#include <stdio.h>

int main(void) {
    VideoBitrate meter = {0};
    // 25 fps and 400,000 output bytes per frame => exactly 80 Mbps.
    for (int i=0; i<75; ++i)
        assert(video_bitrate_accept(&meter,400000,INT64_C(40000000)*i)==0);
    assert(video_bitrate_accept(&meter,200000,INT64_C(3000000000))==80000000);
    for (int i=76; i<150; ++i)
        assert(video_bitrate_accept(&meter,200000,INT64_C(40000000)*i)==80000000);
    assert(video_bitrate_accept(&meter,200000,INT64_C(6000000000))==40000000);
    // Backward or far-forward seeks/discontinuities must discard old samples.
    video_bitrate_reset(&meter);
    assert(video_bitrate_accept(&meter,400000,INT64_C(600000000000))==0);
    for(int i=1;i<75;++i)
        assert(video_bitrate_accept(&meter,400000,INT64_C(600000000000)+INT64_C(40000000)*i)==0);
    assert(video_bitrate_accept(&meter,400000,INT64_C(603000000000))==80000000);
    assert(video_bitrate_accept(&meter,400000,INT64_C(601000000000))==0);
    assert(video_bitrate_accept(&meter,400000,INT64_C(650000000000))==0);
    // Short PTS reordering, or duplicate timestamps, must not reset the window.
    video_bitrate_reset(&meter);
    assert(video_bitrate_accept(&meter,100000,0)==0);
    assert(video_bitrate_accept(&meter,100000,80000000)==0);
    assert(video_bitrate_accept(&meter,100000,40000000)==0);
    assert(meter.bytes==300000 && meter.latest_ns==80000000);
    assert(video_bitrate_accept(&meter,100000,80000000)==0);
    assert(meter.bytes==400000);
    puts("OK: video bitrate uses media-time payload, adapts to VBR, resets after seek");
}
