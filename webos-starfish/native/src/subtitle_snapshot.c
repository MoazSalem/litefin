/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "subtitle_snapshot.h"
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#define CUES 128
#define PUBLISH_CUES 12
#define MAX_TEXT 1024
typedef struct {int index;int64_t start,end;size_t length;unsigned char data[MAX_TEXT];} Cue;
static Cue cues[CUES];
static unsigned head,count;
static pthread_mutex_t mutex=PTHREAD_MUTEX_INITIALIZER;
void subtitle_clear(void){pthread_mutex_lock(&mutex);head=count=0;pthread_mutex_unlock(&mutex);}
void subtitle_add(int index,int64_t start,int64_t end,const unsigned char *bytes,size_t length){
    if(index<0||start<0||end<=start||!bytes||!length||length>MAX_TEXT)return;
    pthread_mutex_lock(&mutex);
    Cue *c=&cues[head];c->index=index;c->start=start;c->end=end;c->length=length;memcpy(c->data,bytes,length);
    head=(head+1)%CUES;if(count<CUES)count++;
    pthread_mutex_unlock(&mutex);
}
static void serialize(char *out,size_t size,int64_t position,int timed){
    if(size<3)return;
    pthread_mutex_lock(&mutex);size_t used=0;out[used++]='[';
    unsigned wrote=0;
    /* Prioritize still-active cues, then upcoming cues. The legacy latest
       snapshot is retained for callers without a presentation timestamp. */
    for(unsigned pass=0;pass<(timed?2u:1u);pass++){
      unsigned first=timed?0:(count>PUBLISH_CUES?count-PUBLISH_CUES:0);
      for(unsigned i=first;i<count&&wrote<PUBLISH_CUES;i++){
        const Cue *c=&cues[(head+CUES-count+i)%CUES];
        if(timed){
            if(pass==0 && !(c->start<=position&&position<c->end))continue;
            if(pass==1 && !(c->start>position&&c->start-position<=5000))continue;
        }
        char prefix[160];int n=snprintf(prefix,sizeof prefix,"%s{\"index\":%d,\"startMs\":%lld,\"endMs\":%lld,\"hex\":\"",used>1?",":"",c->index,(long long)c->start,(long long)c->end);
        if(n<0||(size_t)n>=sizeof prefix||used+(size_t)n+2*c->length+4>size)break;
        memcpy(out+used,prefix,(size_t)n);used+=(size_t)n;
        static const char hex[]="0123456789abcdef";
        for(size_t j=0;j<c->length;j++){out[used++]=hex[c->data[j]>>4];out[used++]=hex[c->data[j]&15];}
        out[used++]='"';out[used++]='}';wrote++;
      }
    }
    out[used++]=']';out[used]=0;pthread_mutex_unlock(&mutex);
}

void subtitle_json(char *out,size_t size){serialize(out,size,0,0);}
void subtitle_json_at(char *out,size_t size,int64_t position){serialize(out,size,position,1);}
