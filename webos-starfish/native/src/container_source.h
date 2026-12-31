/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef CONTAINER_SOURCE_H
#define CONTAINER_SOURCE_H
#include <stddef.h>
#include <stdint.h>
typedef struct ContainerSource ContainerSource;
typedef struct { const unsigned char *data; unsigned size; int type; int64_t pts_ns; int64_t pace_ns; } MediaPacket;
typedef struct { int width,height,fps_num,fps_den,hevc,dv_profile,dv_source,transfer,audio_rate,audio_channels,audio_atmos,sar_num,sar_den,seekable; int64_t duration_ms; const char *audio; } MediaInfo;
int container_select(const char *url,int audio_index,const char *auth_token);
ContainerSource *container_open(void);
void container_error_json(char *out,size_t size);
void container_subtitle_tracks_json(char *out,size_t size);
void container_tracks_json(char *out,size_t size);
void container_rate_json(char *out,size_t size);
MediaInfo container_info(void);
const char *container_hdr(void);
int container_switch_audio(ContainerSource *,int audio_ordinal);
int container_seek(ContainerSource *,int64_t target_ms,MediaPacket *first);
int container_next(ContainerSource *, MediaPacket *);
void container_interrupt(ContainerSource *,int interrupt);
void container_close(ContainerSource *);
#endif
