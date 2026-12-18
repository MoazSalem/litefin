// SPDX-License-Identifier: GPL-3.0-or-later
#include "wnk/media/dovi.hpp"
#include <vector>
#include <cstring>
extern "C" int rewrite_p7(const unsigned char *p, size_t n, const unsigned char **out, size_t *len, unsigned long long *rpu, unsigned long long *el) {
    static std::vector<uint8_t> au;
    try {
        au.assign(p,p+n);
        wnk::media::DoviStats stats;
        wnk::media::hevc_dovi_p7_to_p81(&au,wnk::media::dovi_rpu_to_p81,&stats);
        *rpu += stats.rpu_converted; *el += stats.el_dropped;
        if(stats.rpu_dropped) return -1;
        *out=au.data(); *len=au.size(); return 0;
    } catch (...) { return -1; }
}
