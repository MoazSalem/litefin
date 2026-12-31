/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef VIDEO_RECT_H
#define VIDEO_RECT_H
#include <stdint.h>
typedef struct { int x,y,width,height; } VideoRect;
/* Largest rectangle with the picture's shape, centred on the screen. The compositor stretches the
 * exported window to the rectangle it is given, so a film stored without its black bars
 * (3840x1600) needs the bars here. sar is the sample aspect ratio, 0 when unknown. */
static inline VideoRect video_fit(int width,int height,int sar_num,int sar_den,int screen_width,int screen_height){
    /* A bar thinner than this is cropping or rounding (1920x1072, 1920x1088), not the picture's shape. */
    const int ignored_bar=8;
    VideoRect r={0,0,screen_width,screen_height};
    if(width<=0||height<=0)return r;
    if(sar_num<=0||sar_den<=0)sar_num=sar_den=1;
    int64_t w=(int64_t)width*sar_num,h=(int64_t)height*sar_den;
    if(w*screen_height>h*screen_width){
        int fit=(int)((screen_width*h+w/2)/w);
        if(fit<1)fit=1;
        if(screen_height-fit>2*ignored_bar){r.height=fit;r.y=(screen_height-fit)/2;}
    }else{
        int fit=(int)((screen_height*w+h/2)/h);
        if(fit<1)fit=1;
        if(screen_width-fit>2*ignored_bar){r.width=fit;r.x=(screen_width-fit)/2;}
    }
    return r;
}
#endif
