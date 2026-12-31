/* SPDX-License-Identifier: GPL-3.0-or-later */
#define _POSIX_C_SOURCE 200809L
#include "container_source.h"
#include <stdatomic.h>
#include <time.h>
#include <stdlib.h>
#include <stdio.h>
struct ContainerSource { unsigned video,audio; int stalled; atomic_int interrupt; };
ContainerSource *container_open(void){return getenv("MOCK_OPEN_FAIL")?NULL:calloc(1,sizeof(ContainerSource));}
void container_error_json(char *out,size_t size){snprintf(out,size,"{\"returnValue\":false,\"stage\":\"container_open\",\"detail\":\"mock_failure\"}");}
void container_rate_json(char *out,size_t size){snprintf(out,size,"{\"configuredFps\":\"24/1\",\"guessedFps\":\"1000/1\"}");}
void container_interrupt(ContainerSource *s,int interrupt){atomic_store(&s->interrupt,interrupt);}
void container_close(ContainerSource *s){free(s);}
int container_next(ContainerSource *s,MediaPacket *p){
    static const unsigned char v[]={0,0,0,1,0x65,0x80};
    static const unsigned char a[]={0xff,0xf1,0x4c,0x80,1,0x1f,0xfc,0};
    if(getenv("MOCK_STALL")&&!s->stalled&&s->video>=26){
        s->stalled=1;for(int i=0;i<220;i++){if(atomic_load(&s->interrupt))return -99;const struct timespec t={0,10000000};nanosleep(&t,NULL);}
    }
    if(s->video>=576 && s->audio>=1125)return 0;
    long long vt=(long long)s->video*1000000000/24,at=(long long)s->audio*1024*1000000000/48000;
    if(s->video<576 && (s->audio>=1125||vt<=at)){*p=(MediaPacket){v,sizeof v,1,vt,vt};s->video++;}
    else {*p=(MediaPacket){a,sizeof a,2,at,at};s->audio++;}
    return 1;
}

MediaInfo container_info(void){int dolby=getenv("MOCK_DOLBY")!=NULL;return (MediaInfo){.width=640,.height=360,.fps_num=24,.fps_den=1,.hevc=dolby,.dv_profile=dolby?5:-1,.dv_source=dolby?5:-1,.audio=dolby?"AC3 PLUS":"AAC",.audio_atmos=dolby,.audio_rate=48000,.audio_channels=2,.seekable=getenv("MOCK_SEEK")!=NULL,.duration_ms=24000};}
int container_seek(ContainerSource *s,int64_t ms,MediaPacket *p){s->video=(unsigned)(ms*24/1000); s->audio=(unsigned)(ms*48000/1024000); if(s->audio<1125)s->audio++; static const unsigned char v[]={0,0,0,1,0x65,0x80};long long t=(long long)s->video*1000000000/24;s->video++;*p=(MediaPacket){v,sizeof v,1,t,t};return 1;}

const char *container_hdr(void){return "";}

void container_tracks_json(char *out,size_t size){snprintf(out,size,"[]");}

void container_subtitle_tracks_json(char *out,size_t size){snprintf(out,size,"[]");}

int container_switch_audio(ContainerSource *s,int ordinal){(void)s;return ordinal<2?0:-1;}
