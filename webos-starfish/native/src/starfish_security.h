/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef STARFISH_SECURITY_H
#define STARFISH_SECURITY_H
#include <stddef.h>
#include <string.h>

#ifndef STARFISH_APP_ID
#define STARFISH_APP_ID "org.litefin.starfish"
#endif
#define STARFISH_AUTH_MAX 512
#define STARFISH_SERVICE_ID STARFISH_APP_ID ".starfish"

static inline int starfish_valid_auth_token(const char *token) {
    if (!token || !*token) return 0;
    size_t n = 0;
    for (const unsigned char *p = (const unsigned char *)token; *p; ++p) {
        if (++n > STARFISH_AUTH_MAX) return 0;
        if (!((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') ||
              (*p >= '0' && *p <= '9') || strchr("._~+/=-", *p))) return 0;
    }
    return 1;
}

/* Require the exact application ID and its LS2 sender name. On LG webOS
 * 6.6 the WAM bridge registers appId-<decimal instance identifier>.
 * Do not accept arbitrary prefixes, other apps or generic WAM names.
 * Keep the plain exact application name for implementations without suffix. */
static inline int starfish_caller_allowed(const char *app, const char *sender) {
    if (!app || strcmp(app, STARFISH_APP_ID) || !sender) return 0;
    if (!strcmp(sender, STARFISH_APP_ID)) return 1;
    const char prefix[] = STARFISH_APP_ID "-";
    if (strncmp(sender, prefix, sizeof prefix - 1)) return 0;
    const char *suffix = sender + sizeof prefix - 1;
    if (*suffix < '1' || *suffix > '9') return 0;
    size_t count = 0;
    for (const char *p = suffix; *p; ++p) {
        if (*p < '0' || *p > '9' || ++count > 10) return 0;
    }
    return 1;
}
#endif
