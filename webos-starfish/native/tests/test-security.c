/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "starfish_security.h"
#include <assert.h>
#include <stdio.h>

int main(void) {
    assert(starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID));
    assert(starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-2772"));
    assert(starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-12345"));
    assert(starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-1"));
    assert(!starfish_caller_allowed("org.other.app", STARFISH_APP_ID "-2772"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID ".other", STARFISH_APP_ID "-2772"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, "org.other.service"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, "com.palm.webappmanager"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, "com.webos.webappmanager"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, "com.webos.service.webappmanager"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID ".evil-2772"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-0"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-02772"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-2772x"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-2772-1"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-12345678901"));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, STARFISH_APP_ID "-2772 "));
    assert(!starfish_caller_allowed(STARFISH_APP_ID, NULL));
    assert(!starfish_caller_allowed(NULL, STARFISH_APP_ID));
    assert(!starfish_caller_allowed("", ""));
    assert(starfish_valid_auth_token("fixture-token+1/=_~."));
    assert(!starfish_valid_auth_token(NULL));
    assert(!starfish_valid_auth_token(""));
    assert(!starfish_valid_auth_token("xyz\r\nX-Injected: 1"));
    assert(!starfish_valid_auth_token("a b"));
    assert(!starfish_valid_auth_token("a\"b"));
    assert(!starfish_valid_auth_token("a\\b"));
    char token[STARFISH_AUTH_MAX + 2];
    memset(token, 'a', sizeof token); token[sizeof token-1] = 0;
    assert(!starfish_valid_auth_token(token));
    token[sizeof token-2] = 0;
    assert(starfish_valid_auth_token(token));
    puts("OK: 30 native caller and credential-validation assertions");
}
