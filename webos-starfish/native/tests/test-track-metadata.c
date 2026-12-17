/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "track_metadata.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
int main(void){
    char item[220+TRACK_TITLE_FIELD_MAX];
    const char base[]="{\"Index\":0}";
    size_t length=strlen(base);
    strcpy(item,base);
    size_t n=track_append_title(item,sizeof item,length,"\xd0\x94\xd1\x83\xd0\xb1\xd0\xbb\xd1\x8f\xd0\xb6",sizeof item-1);
    assert(n==strlen(item));
    assert(!strcmp(item,"{\"Index\":0,\"titleHex\":\"d094d183d0b1d0bbd18fd0b6\"}"));
    strcpy(item,base);
    track_append_title(item,sizeof item,length,"\"<>&\n",sizeof item-1);
    assert(!strcmp(item,"{\"Index\":0,\"titleHex\":\"223c3e260a\"}"));
    strcpy(item,base);
    assert(track_append_title(item,sizeof item,length,NULL,sizeof item-1)==length);
    assert(track_append_title(item,sizeof item,length,"",sizeof item-1)==length);
    assert(track_append_title(item,sizeof item,length,"Long",length)==length);
    assert(!strcmp(item,base));
    unsigned char long_title[TRACK_TITLE_BYTES+4];
    memset(long_title,'A',TRACK_TITLE_BYTES-1);
    long_title[TRACK_TITLE_BYTES-1]=0xd0;
    long_title[TRACK_TITLE_BYTES]=0x90;
    long_title[TRACK_TITLE_BYTES+1]='B';
    long_title[TRACK_TITLE_BYTES+2]=0;
    n=track_append_title(item,sizeof item,length,(const char*)long_title,sizeof item-1);
    const char *hex=strstr(item,"titleHex\":\"")+strlen("titleHex\":\"");
    assert(strspn(hex,"41")==2*(TRACK_TITLE_BYTES-1));
    assert(n==strlen(item));
    assert(!strcmp(hex+2*(TRACK_TITLE_BYTES-1),"\"}"));
    strcpy(item,base);
    assert(track_append_title(item,length+1,length,"abc",sizeof item-1)==length);
    puts("OK: bounded track metadata, Cyrillic, JSON safety, UTF-8 truncation, fallback");
}
