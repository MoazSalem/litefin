/* SPDX-License-Identifier: GPL-3.0-or-later */
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include "hevc_sei.h"
#define VPS 0,0,0,1,0x40,1,0x0c
#define SEI 0,0,0,1,0x4e,1
#define SLICE 0,0,1,0x26,1,0xaf,0,0,1,0x4e,1,4,6,0xb5,0,0x3c,0,1,4,0x80
/* The payload ends in zeros, so it carries an emulation prevention byte: 00 00 03 00. */
#define PLUS 4,11,0xb5,0,0x3c,0,1,4,1,0,0,3,0,0x40
#define MASTERING 137,4,0x11,0x22,0,0x33
#define LIGHT 144,4,3,0xe8,1,0x90
static void check(const uint8_t *in,size_t n,const uint8_t *want,size_t m){
    uint8_t *b=malloc(n);assert(b);memcpy(b,in,n);
    size_t r=hevc_strip_hdr10plus(b,n);
    if(r!=m||memcmp(b,want,m)){for(size_t i=0;i<r;i++)printf("%02x ",b[i]);puts("");assert(0);}
    free(b);
}
#define CHECK(a,b) check(a,sizeof a,b,sizeof b)
int main(void){
    const uint8_t only[]={VPS,SEI,PLUS,0x80,SLICE},only_out[]={VPS,0,SLICE};
    CHECK(only,only_out);
    const uint8_t mixed[]={VPS,SEI,MASTERING,PLUS,LIGHT,0x80,SLICE},mixed_out[]={VPS,SEI,MASTERING,LIGHT,0x80,SLICE};
    CHECK(mixed,mixed_out);
    const uint8_t two[]={VPS,SEI,PLUS,0x80,SEI,LIGHT,0x80,SEI,PLUS,0x80,SLICE},two_out[]={VPS,SEI,LIGHT,0x80,0,SLICE};
    CHECK(two,two_out);
    const uint8_t last[]={VPS,SEI,PLUS,0x80},last_out[]={VPS,0};
    CHECK(last,last_out);
    /* Bytes that only look like a start code once the message between them is gone. */
    const uint8_t join[]={SEI,5,2,9,0,PLUS,0,1,7,0x80,SLICE},join_out[]={SEI,5,2,9,0,0,3,1,7,0x80,SLICE};
    CHECK(join,join_out);
    /* Left alone: other user data (captions), other metadata, damaged messages, slices. */
    const uint8_t captions[]={VPS,SEI,4,6,0xb5,0,0x31,0x47,0x41,0x39,0x80,SLICE};
    CHECK(captions,captions);
    const uint8_t hdr10[]={VPS,SEI,MASTERING,LIGHT,0x80,SLICE};
    CHECK(hdr10,hdr10);
    const uint8_t truncated[]={VPS,SEI,4,200,0xb5,0,0x3c,0,1,4,0x80,SLICE};
    CHECK(truncated,truncated);
    const uint8_t slice[]={SLICE};
    CHECK(slice,slice);
    assert(hevc_has_sei(only,sizeof only)&&!hevc_has_sei(slice,sizeof slice));
    /* Damaged input must never read or write outside the buffer (run with a sanitizer). */
    srand(1);
    for(int i=0;i<200000;i++){
        uint8_t in[sizeof mixed];memcpy(in,mixed,sizeof in);
        for(int j=rand()%4;j>=0;j--)in[rand()%(int)sizeof in]=(uint8_t)(rand()%5?rand():rand()%4);
        size_t n=1+(size_t)rand()%sizeof in;uint8_t *b=malloc(n);assert(b);memcpy(b,in,n);
        hevc_has_sei(b,n);assert(hevc_strip_hdr10plus(b,n)<=n);free(b);
    }
    puts("OK: HDR10+ metadata removed, everything else kept");return 0;
}
