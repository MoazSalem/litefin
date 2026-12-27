/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef HTTP_READER_BRIDGE_H
#define HTTP_READER_BRIDGE_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct HttpReader HttpReader;
/* 1 opened, 0 system curl unavailable, -1 failed. No caller may use FFmpeg HTTP as a fallback. */
int http_reader_open(const char *url,const char *auth_token,HttpReader **out);
int64_t http_reader_read(HttpReader *,void *,size_t);
int http_reader_seek(HttpReader *,int64_t);
int64_t http_reader_size(HttpReader *);
int64_t http_reader_position(HttpReader *);
int http_reader_seekable(HttpReader *);
int http_reader_interrupted(HttpReader *);
void http_reader_interrupt(HttpReader *,int);
void http_reader_close(HttpReader *);
#ifdef __cplusplus
}
#endif
#endif
