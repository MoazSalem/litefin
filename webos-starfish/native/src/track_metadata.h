/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef STARFISH_TRACK_METADATA_H
#define STARFISH_TRACK_METADATA_H
#include <stddef.h>
#include <string.h>

/* Local file metadata is untrusted. Carry only ASCII hex in the JSON;
 * the UI decodes UTF-8 and renders it as literal text, never HTML. */
#define TRACK_TITLE_BYTES 192u
#define TRACK_TITLE_FIELD_MAX (2u * TRACK_TITLE_BYTES + 16u)

/* Add optional title to a complete JSON object, if both budgets allow.
 * Return the original length unchanged if no title fits. */
static inline size_t track_append_title(char *item,size_t capacity,size_t length,
                                        const char *title,size_t max_length) {
    if (!title || !*title || !length || length >= capacity || item[length-1]!='}') return length;
    size_t n=0;
    while (n<TRACK_TITLE_BYTES && title[n]) ++n;
    /* Do not split a multibyte UTF-8 code point at the byte limit. */
    while (n>0 && ((unsigned char)title[n]&0xc0u)==0x80u) --n;
    if (!n) return length;
    static const char prefix[]=",\"titleHex\":\"";
    const size_t total=length-1+(sizeof prefix-1)+2*n+2;
    if (total>=capacity || total>max_length) return length;
    size_t pos=length-1;
    memcpy(item+pos,prefix,sizeof prefix-1);pos+=sizeof prefix-1;
    static const char hex[]="0123456789abcdef";
    for(size_t i=0;i<n;i++){
        unsigned char c=(unsigned char)title[i];
        item[pos++]=hex[c>>4];item[pos++]=hex[c&15];
    }
    item[pos++]='"';item[pos++]='}';item[pos]=0;
    return pos;
}
#endif
