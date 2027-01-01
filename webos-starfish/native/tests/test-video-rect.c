/* SPDX-License-Identifier: GPL-3.0-or-later */
#include <assert.h>
#include <stdio.h>
#include "video_rect.h"
static void check(int w,int h,int sn,int sd,int x,int y,int rw,int rh){
    VideoRect r=video_fit(w,h,sn,sd,1920,1080);
    if(r.x!=x||r.y!=y||r.width!=rw||r.height!=rh){printf("%dx%d (%d:%d): %d,%d %dx%d\n",w,h,sn,sd,r.x,r.y,r.width,r.height);assert(0);}
}
int main(void){
    check(3840,2160,1,1,0,0,1920,1080);
    check(1280,720,0,1,0,0,1920,1080);
    check(3840,1600,1,1,0,140,1920,800);   /* 2.40:1 without baked-in bars */
    check(1920,804,1,1,0,138,1920,804);
    check(3840,2076,1,1,0,21,1920,1038);   /* 1.85:1 */
    check(1440,1080,1,1,240,0,1440,1080);  /* 4:3 */
    check(1440,1080,4,3,0,0,1920,1080);    /* anamorphic 16:9 */
    check(720,576,64,45,0,0,1920,1080);    /* anamorphic PAL */
    check(720,576,16,15,240,0,1440,1080);  /* 4:3 PAL */
    check(1080,1920,1,1,656,0,608,1080);   /* portrait */
    check(1920,1088,1,1,0,0,1920,1080);    /* uncropped macroblock padding */
    check(1920,1072,1,1,0,0,1920,1080);
    check(0,0,1,1,0,0,1920,1080);
    check(3840,2160,-1,0,0,0,1920,1080);
    check(3840,1,1,1,0,539,1920,1);
    check(1,2160,1,1,959,0,1,1080);
    puts("OK: picture keeps its shape on the screen");return 0;
}
