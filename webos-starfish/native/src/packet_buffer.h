/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef PACKET_BUFFER_H
#define PACKET_BUFFER_H
#include "container_source.h"
#include <stdint.h>
#include <stddef.h>
/* Standalone Phase3D PlaybackController defaults, in milliseconds. */
#define PB_MAX_BYTES (64u << 20)
#define PB_MAX_PACKETS 8192u
#define PB_MAX_MS 4000
#define PB_PRIME_VIDEO_MS 700
#define PB_PRIME_AUDIO_MS 300
#define PB_PRIME_VIDEO_MAX_MS 2500
#define PB_REBUFFER_LOW_MS 300
#define PB_REBUFFER_GOAL_MS 2000
#define PB_LEAD_MS 1000
typedef struct PacketBuffer PacketBuffer;
typedef struct {
    size_t bytes, peak_bytes, packets;
    int64_t span_ms[2];
    int empty[2], done, error, pressure;
} BufferSnapshot;
/* A single consumer owns heads and controls; reader owns the container
 * except while parked. Pointers returned by peek survive reader appends. */
PacketBuffer *pb_create(ContainerSource *source, int has_audio);
int pb_start(PacketBuffer *b,const MediaPacket *first,int has_audio);
void pb_park(PacketBuffer *b);
void pb_clear(PacketBuffer *b);
void pb_destroy(PacketBuffer *b);
const MediaPacket *pb_peek(PacketBuffer *b,int lane);
void pb_pop(PacketBuffer *b,int lane);
BufferSnapshot pb_snapshot(PacketBuffer *b);
int pb_primed(BufferSnapshot s,int audio,int rebuffer);
#endif
