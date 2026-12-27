/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef LITEFIN_USB_BROWSER_H
#define LITEFIN_USB_BROWSER_H
#include <stddef.h>
/* Tokens are hex-encoded paths, relative to the USB root. */
int usb_resolve(const char *token, int directory, char *out, size_t size);
char *usb_browse(const char *token);
#endif
