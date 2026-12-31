/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef HEVC_SEI_H
#define HEVC_SEI_H
#include <stddef.h>
#include <stdint.h>
#include <string.h>
/* Removes HDR10+ metadata (SMPTE ST 2094-40) from an Annex B HEVC access unit. LG TVs do not
 * support it, and it can disturb playback when it reaches Starfish; Kodi removes it for that reason
 * too. The HDR10 metadata, and a Dolby Vision layer beside it, stay as they are. */
#define HEVC_NAL_VCL_END 32
#define HEVC_NAL_SEI_PREFIX 39
#define HEVC_SEI_MAX 4096
static inline size_t hevc_start_code(const uint8_t *d,size_t size,size_t from){
    for(size_t i=from;i+3<=size;i++)if(!d[i]&&!d[i+1]&&d[i+2]==1)return i;
    return size;
}
static inline int hevc_is_hdr10plus(unsigned type,const uint8_t *p,size_t size){
    /* user_data_registered_itu_t_t35: USA, Samsung, ST 2094-40, application 4 */
    static const uint8_t id[]={0xb5,0x00,0x3c,0x00,0x01,0x04};
    return type==4&&size>=sizeof id&&!memcmp(p,id,sizeof id);
}
/* Rewrites one SEI NAL unit without its HDR10+ messages. Returns the new size: 0 when nothing else
 * was in it, `size` when it was left alone. */
static inline size_t hevc_filter_sei(uint8_t *nal,size_t size){
    uint8_t raw[HEVC_SEI_MAX],kept[HEVC_SEI_MAX];
    size_t n=0,k=0,pos=0;
    if(size<4||size>HEVC_SEI_MAX)return size;
    for(size_t i=2,zeros=0;i<size;i++){
        if(zeros>=2&&nal[i]==3){zeros=0;continue;}
        zeros=nal[i]?0:zeros+1;raw[n++]=nal[i];
    }
    while(n&&!raw[n-1])n--;
    if(!n||raw[n-1]!=0x80)return size;
    n--;
    int removed=0;
    while(pos<n){
        size_t start=pos,length=0;unsigned type=0;
        while(pos<n&&raw[pos]==0xff){type+=255;pos++;}
        if(pos>=n)return size;
        type+=raw[pos++];
        while(pos<n&&raw[pos]==0xff){length+=255;pos++;}
        if(pos>=n)return size;
        length+=raw[pos++];
        if(length>n-pos)return size;
        if(hevc_is_hdr10plus(type,raw+pos,length))removed=1;
        else{memcpy(kept+k,raw+start,pos+length-start);k+=pos+length-start;}
        pos+=length;
    }
    if(!removed)return size;
    if(!k)return 0;
    kept[k++]=0x80;
    size_t out=2;
    for(size_t i=0,zeros=0;i<k;i++){
        if(zeros>=2&&kept[i]<=3){raw[out++]=3;zeros=0;}
        zeros=kept[i]?0:zeros+1;raw[out++]=kept[i];
        if(out+2>size)return size;
    }
    memcpy(nal+2,raw+2,out-2);
    return out;
}
/* Edits the access unit in place and returns its new size. Prefix SEI comes before the first slice,
 * so the picture data itself is never scanned. */
static inline size_t hevc_strip_hdr10plus(uint8_t *au,size_t size){
    size_t sc=hevc_start_code(au,size,0);
    while(sc+5<=size){
        size_t nal=sc+3,next;
        int type=(au[nal]>>1)&0x3f;
        if(type<HEVC_NAL_VCL_END)break;
        next=hevc_start_code(au,size,nal);
        if(type==HEVC_NAL_SEI_PREFIX){
            size_t end=next;
            while(end>nal&&!au[end-1])end--;
            size_t left=hevc_filter_sei(au+nal,end-nal);
            if(left!=end-nal){
                size_t from=left?end:next,to=left?nal+left:sc;
                memmove(au+to,au+from,size-from);
                size-=from-to;next-=from-to;
            }
        }
        sc=next;
    }
    return size;
}
/* Read-only check, so that packets without HDR10+ are not copied to be edited. */
static inline int hevc_has_sei(const uint8_t *au,size_t size){
    for(size_t sc=hevc_start_code(au,size,0);sc+5<=size;sc=hevc_start_code(au,size,sc+3)){
        int type=(au[sc+3]>>1)&0x3f;
        if(type<HEVC_NAL_VCL_END)return 0;
        if(type==HEVC_NAL_SEI_PREFIX)return 1;
    }
    return 0;
}
#endif
