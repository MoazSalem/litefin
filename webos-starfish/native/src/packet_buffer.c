/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Reader/lanes/priming adapted from Phase3D media/src/controller.cpp.
 * All FFmpeg packet data is borrowed: copy before another demux operation. */
#include "packet_buffer.h"
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
typedef struct Node { struct Node *next; MediaPacket packet; unsigned char data[]; } Node;
struct PacketBuffer {
    ContainerSource *source;
    pthread_t reader;
    pthread_mutex_t mutex;
    pthread_cond_t cv;
    Node *head[2], *tail[2];
    size_t bytes, peak_bytes, packets;
    int on, busy, quit, done, error, pressure, has_audio;
};
static int64_t span(PacketBuffer *b,int lane){
    if(!b->head[lane])return 0;
    int64_t ns=b->tail[lane]->packet.pace_ns-b->head[lane]->packet.pace_ns;
    return ns>0?ns/1000000:0;
}
static int room(PacketBuffer *b){
    return b->bytes<PB_MAX_BYTES && b->packets<PB_MAX_PACKETS &&
        (!b->head[0] || (b->has_audio&&!b->head[1]) ||
         (span(b,0)<PB_MAX_MS && (!b->has_audio||span(b,1)<PB_MAX_MS)));
}
static int valid(const MediaPacket *p){
    return (p->type==1||p->type==2) && p->data && p->size &&
        p->size<=(p->type==1?8u<<20:1u<<20);
}
static int append(PacketBuffer *b,const MediaPacket *p){
    if(!valid(p))return -EINVAL;
    Node *n=malloc(sizeof *n+p->size);if(!n)return -ENOMEM;
    n->packet=*p;n->packet.data=n->data;n->next=NULL;
    memcpy(n->data,p->data,p->size);
    int lane=p->type-1;
    if(b->tail[lane])b->tail[lane]->next=n;else b->head[lane]=n;
    b->tail[lane]=n;b->packets++;b->bytes+=p->size;
    if(b->bytes>b->peak_bytes)b->peak_bytes=b->bytes;
    return 0;
}
static void *reader(void *arg){
    PacketBuffer *b=arg;pthread_mutex_lock(&b->mutex);
    while(!b->quit){
        while(!b->quit&&(!b->on||b->done||b->error||!room(b)))pthread_cond_wait(&b->cv,&b->mutex);
        if(b->quit)break;
        MediaPacket p;b->busy=1;pthread_mutex_unlock(&b->mutex);
        int rc=container_next(b->source,&p);
        pthread_mutex_lock(&b->mutex);
        if(rc>0&&b->on&&!b->quit){
            if(!valid(&p))b->error=-EINVAL;
            else {
                /* Hold at most one borrowed packet until the consumer makes
                 * room; no second FFmpeg read can invalidate its storage. */
                while(b->on&&!b->quit&&b->bytes+p.size>PB_MAX_BYTES){
                    b->pressure=1;pthread_cond_broadcast(&b->cv);pthread_cond_wait(&b->cv,&b->mutex);
                }
                b->pressure=0;
                if(b->on&&!b->quit)b->error=append(b,&p);
            }
        }else if(b->on&&!b->quit){
            if(rc<0)b->error=rc;else b->done=1;
        }
        b->busy=0;pthread_cond_broadcast(&b->cv);
    }
    pthread_mutex_unlock(&b->mutex);return NULL;
}
PacketBuffer *pb_create(ContainerSource *source,int audio){
    PacketBuffer *b=calloc(1,sizeof *b);if(!b)return NULL;
    b->source=source;b->has_audio=audio;
    if(pthread_mutex_init(&b->mutex,NULL)){free(b);return NULL;}
    if(pthread_cond_init(&b->cv,NULL)){pthread_mutex_destroy(&b->mutex);free(b);return NULL;}
    if(pthread_create(&b->reader,NULL,reader,b)){pthread_cond_destroy(&b->cv);pthread_mutex_destroy(&b->mutex);free(b);return NULL;}
    return b;
}
int pb_start(PacketBuffer *b,const MediaPacket *first,int has_audio){
    pthread_mutex_lock(&b->mutex);
    b->has_audio=has_audio;
    int rc=first?append(b,first):0;
    if(!rc){container_interrupt(b->source,0);b->on=1;pthread_cond_broadcast(&b->cv);}
    pthread_mutex_unlock(&b->mutex);return rc;
}
void pb_park(PacketBuffer *b){
    pthread_mutex_lock(&b->mutex);b->on=0;
    container_interrupt(b->source,1);pthread_cond_broadcast(&b->cv);
    while(b->busy)pthread_cond_wait(&b->cv,&b->mutex);
    container_interrupt(b->source,0);
    pthread_mutex_unlock(&b->mutex);
}
void pb_clear(PacketBuffer *b){
    pthread_mutex_lock(&b->mutex);
    for(int i=0;i<2;i++){Node *n=b->head[i];while(n){Node *next=n->next;free(n);n=next;}b->head[i]=b->tail[i]=NULL;}
    b->bytes=b->packets=0;b->done=b->error=b->pressure=0;
    pthread_mutex_unlock(&b->mutex);
}
void pb_destroy(PacketBuffer *b){
    if(!b)return;
    pthread_mutex_lock(&b->mutex);b->on=0;b->quit=1;container_interrupt(b->source,1);
    pthread_cond_broadcast(&b->cv);pthread_mutex_unlock(&b->mutex);
    pthread_join(b->reader,NULL);container_interrupt(b->source,0);
    pb_clear(b);pthread_cond_destroy(&b->cv);pthread_mutex_destroy(&b->mutex);free(b);
}
const MediaPacket *pb_peek(PacketBuffer *b,int lane){
    pthread_mutex_lock(&b->mutex);const MediaPacket *p=b->head[lane]?&b->head[lane]->packet:NULL;
    pthread_mutex_unlock(&b->mutex);return p;
}
void pb_pop(PacketBuffer *b,int lane){
    pthread_mutex_lock(&b->mutex);Node *n=b->head[lane];
    if(n){b->head[lane]=n->next;if(!b->head[lane])b->tail[lane]=NULL;b->bytes-=n->packet.size;b->packets--;free(n);}
    pthread_cond_broadcast(&b->cv);pthread_mutex_unlock(&b->mutex);
}
BufferSnapshot pb_snapshot(PacketBuffer *b){
    pthread_mutex_lock(&b->mutex);
    BufferSnapshot s={.bytes=b->bytes,.peak_bytes=b->peak_bytes,.packets=b->packets,.done=b->done,.error=b->error,
        .pressure=b->pressure||!room(b)};
    for(int i=0;i<2;i++){s.span_ms[i]=span(b,i);s.empty[i]=!b->head[i];}
    pthread_mutex_unlock(&b->mutex);return s;
}
int pb_primed(BufferSnapshot s,int audio,int rebuffer){
    if(s.done||s.error||s.pressure)return 1;
    if(!rebuffer&&s.span_ms[0]>=PB_PRIME_VIDEO_MAX_MS)return 1;
    return s.span_ms[0]>=(rebuffer?PB_REBUFFER_GOAL_MS:PB_PRIME_VIDEO_MS) &&
        (!audio||s.span_ms[1]>=(rebuffer?PB_REBUFFER_GOAL_MS:PB_PRIME_AUDIO_MS));
}
