/* SPDX-License-Identifier: GPL-3.0-or-later
 * Diagnostic only. ABI and BUFFERSTREAM payload follow webOS Native App Kit
 * media/src/starfish_backend.cpp (derived from PlxNative, see included notices).
 */
#ifndef LOAD_PROBE_H
#define LOAD_PROBE_H
#include <stddef.h>
void run_load_probe(char *out, size_t size);
const char *probe_stage(void);
int request_control(int cmd);
int request_seek(long long ms);
int request_audio(int ordinal);
void set_initial_position(long long ms);
void feed_status(char *out,size_t size);
#endif
