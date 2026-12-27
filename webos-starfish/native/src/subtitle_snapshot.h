/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
#include <stddef.h>
#include <stdint.h>
/* Only raw UTF-8 SubRip packets, no ASS/PGS simulation. */
void subtitle_clear(void);
void subtitle_add(int index,int64_t start_ms,int64_t end_ms,const unsigned char *bytes,size_t length);
void subtitle_json(char *out,size_t size);

void subtitle_json_at(char *out,size_t size,int64_t position_ms);
