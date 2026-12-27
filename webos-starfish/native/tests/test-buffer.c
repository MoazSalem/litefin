/* SPDX-License-Identifier: GPL-3.0-or-later */
#define _POSIX_C_SOURCE 200809L
#include "packet_buffer.h"
#include <assert.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
struct ContainerSource { atomic_int interrupted,block,entered; unsigned counter; unsigned char *scratch; int large; };
static void ms(int t){struct timespec ts={t/1000,(t%1000)*1000000L};nanosleep(&ts,NULL);}
void container_interrupt(ContainerSource *s,int b){atomic_store(&s->interrupted,b);}
int container_next(ContainerSource *s,MediaPacket *p){
    if(atomic_load(&s->block)){
        atomic_store(&s->entered,1);
        while(!atomic_load(&s->interrupted)&&atomic_load(&s->block))ms(1);
        if(atomic_load(&s->interrupted))return -99;
    }
    unsigned n=s->counter++;
    unsigned size=s->large?8u<<20:16;
    memset(s->scratch,(int)(n%256),size);
    *p=(MediaPacket){s->scratch,size,s->large?1:1+(n%2),(int64_t)n*20000000,(int64_t)n*20000000};
    return 1;
}
int main(void){
    ContainerSource s={0};s.scratch=malloc(8u<<20);assert(s.scratch);
    PacketBuffer *b=pb_create(&s,1);assert(b);assert(!pb_start(b,NULL,1));
    BufferSnapshot q={0};for(int i=0;i<200;i++){q=pb_snapshot(b);if(q.span_ms[0]>=4000)break;ms(5);}
    assert(q.span_ms[0]>=4000&&q.span_ms[1]>=3900);
    assert(q.bytes<=PB_MAX_BYTES&&pb_primed(q,1,0));
    const MediaPacket *v=pb_peek(b,0),*a=pb_peek(b,1);assert(v&&a&&v->data[0]==0&&a->data[0]==1);
    pb_pop(b,0);assert(pb_peek(b,1)==a);assert(pb_peek(b,0)->data[0]==2);
    pb_park(b);pb_clear(b);assert(pb_snapshot(b).packets==0);
    /* A borrowed packet returned by seek must be copied before restarting reader. */
    unsigned char seed[]={0xAB,0xCD};MediaPacket first={seed,2,1,9000000000LL,9000000000LL};
    atomic_store(&s.block,1);assert(!pb_start(b,&first,1));seed[0]=0;
    for(int i=0;i<100&&!atomic_load(&s.entered);i++)ms(5);
    assert(atomic_load(&s.entered));assert(pb_peek(b,0)->data[0]==0xAB);
    /* Park must interrupt an in-flight read and never enqueue its old result. */
    pb_park(b);assert(!pb_snapshot(b).error);pb_clear(b);assert(!pb_snapshot(b).packets);
    atomic_store(&s.block,0);s.large=1;s.counter=0;
    assert(!pb_start(b,NULL,0));
    for(int i=0;i<200;i++){q=pb_snapshot(b);if(q.bytes==PB_MAX_BYTES)break;ms(5);}
    assert(q.bytes==PB_MAX_BYTES&&q.peak_bytes==PB_MAX_BYTES&&q.packets==8&&q.pressure);
    assert(pb_primed(q,0,0)&&pb_primed(q,0,1));ms(50);assert(pb_snapshot(b).bytes==PB_MAX_BYTES);
    pb_destroy(b);free(s.scratch);
    puts("OK: independent owned lanes, read-ahead time limit, interrupt/park/clear, seed copy, hard 64 MiB payload limit");
}
