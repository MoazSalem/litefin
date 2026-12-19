/* SPDX-License-Identifier: GPL-3.0-or-later */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <pthread.h>
#include <time.h>
#include <string.h>
#include <assert.h>
#include "load_probe.h"
int run_feed_probe(const char*,char*,size_t);
static char out[3072];
static void wait_ms(long ms){struct timespec t={ms/1000,(ms%1000)*1000000};nanosleep(&t,0);}
static void *worker(void *x){(void)x;assert(run_feed_probe("_Window_Id_TEST",out,sizeof out));return NULL;}
static int count(const char *s,const char *key){const char *p=strstr(s,key);assert(p);return atoi(p+strlen(key));}
int main(void){pthread_t t;char a[4096],b[4096];assert(!request_control(3));if(getenv("MOCK_ABSOLUTE"))set_initial_position(6000);assert(!pthread_create(&t,0,worker,0));
if(getenv("MOCK_OPEN_FAIL")){pthread_join(t,0);assert(strstr(out,"\"detail\":\"mock_failure\""));assert(!request_control(1));puts("OK: container open failure propagated");return 0;}
if(getenv("MOCK_REFUSE")){pthread_join(t,0);assert(strstr(out,"\"audioFeedRejected\":1"));assert(strstr(out,"\"unloadCompleted\":true"));puts("OK: rejected audio -> unload");return 0;}
int ok=0;for(int i=0;i<30;i++){wait_ms(100);feed_status(a,sizeof a);if(strstr(a,"\"ready\":true")&&count(a,"\"audioPacketsAccepted\":")>5){ok=1;break;}}
assert(ok);
if(getenv("MOCK_STALL")){
    int seen=0,recovered=0;for(int i=0;i<80;i++){wait_ms(100);feed_status(b,sizeof b);
        if(strstr(b,"\"buffering\":true")&&count(b,"\"rebuffers\":")>0){seen=1;assert(strstr(b,"\"paused\":false"));}
        if(seen&&strstr(b,"\"buffering\":false")&&count(b,"\"packetsAccepted\":")>26){recovered=1;break;}
    }assert(seen&&recovered);assert(request_control(2));pthread_join(t,0);puts("OK: slow reader triggers rebuffer and automatic resume without user pause");return 0;
}
if(getenv("MOCK_BITRATE")){
    int rate=0;
    for(int i=0;i<80;i++){wait_ms(100);feed_status(b,sizeof b);rate=count(b,"\"videoOutputBitrate\":");if(rate)break;}
    // The mock accepts only six video bytes per frame at 24 fps.
    // The audio and the twelve BufferFull retries must not be counted.
    assert(rate==1152);
    assert(request_control(2));pthread_join(t,0);
    assert(count(out,"\"bufferFull\":")==12);
    puts("OK: native status reports only accepted video bytes after filtering");
    return 0;
}
if(getenv("MOCK_FULL")){wait_ms(400);feed_status(b,sizeof b);assert(count(b,"\"packetsAccepted\":")>0);assert(count(b,"\"audioPacketsAccepted\":")>0);assert(request_control(2));pthread_join(t,0);assert(count(out,"\"bufferFull\":")==12);puts("OK: audio advances while video reports BufferFull");return 0;}
if(getenv("MOCK_ABSOLUTE")){
assert(count(a,"\"seekCount\":")==1);assert(count(a,"\"positionMs\":")>=6000);
assert(request_seek(12000));wait_ms(650);feed_status(b,sizeof b);assert(count(b,"\"seekCount\":")==2);assert(count(b,"\"positionMs\":")>=12000);
assert(request_control(1));wait_ms(350);assert(request_seek(2000));wait_ms(650);feed_status(b,sizeof b);assert(count(b,"\"seekCount\":")==3);assert(count(b,"\"positionMs\":")>=2000&&count(b,"\"positionMs\":")<5000);assert(strstr(b,"\"paused\":true"));
assert(request_control(0));wait_ms(300);assert(request_control(2));pthread_join(t,0);assert(strstr(out,"\"seekResult\":1"));puts("OK: resume position + absolute seek including paused seek");return 0;}
if(getenv("MOCK_AUDIO")){assert(request_audio(1));wait_ms(650);feed_status(b,sizeof b);assert(count(b,"\"audioSwitchCount\":")==1);assert(count(b,"\"nativeSeekCount\":")==0);assert(request_control(2));pthread_join(t,0);puts("OK: same worker audio change and decoder reload");return 0;}
if(getenv("MOCK_SEEK")){assert(strstr(a,"\"seekAvailable\":true"));assert(request_control(3));wait_ms(650);feed_status(b,sizeof b);assert(count(b,"\"seekCount\":")==1);assert(count(b,getenv("MOCK_NATIVE_REFUSE")?"\"restartSeekCount\":":"\"nativeSeekCount\":")==1);assert(count(b,"\"positionMs\":")>9000);assert(request_control(4));wait_ms(650);feed_status(b,sizeof b);assert(count(b,"\"seekCount\":")==2);assert(count(b,"\"positionMs\":")<5000);assert(request_control(2));pthread_join(t,0);assert(strstr(out,"\"seekResult\":1"));puts("OK: seek dispatch and restart");return 0;}assert(strstr(a,"\"seekAvailable\":false"));assert(!request_control(3));assert(request_control(1));wait_ms(350);feed_status(a,sizeof a);assert(strstr(a,"\"paused\":true"));wait_ms(350);feed_status(b,sizeof b);assert(!strcmp(a,b));assert(request_control(0));wait_ms(450);feed_status(b,sizeof b);assert(strstr(b,"\"paused\":false"));assert(count(b,"\"audioPacketsAccepted\":")>count(a,"\"audioPacketsAccepted\":"));assert(count(b,"\"packetsAccepted\":")>count(a,"\"packetsAccepted\":"));assert(request_control(2));pthread_join(t,0);assert(strstr(out,"\"endReason\":\"user_stop\""));assert(strstr(out,"\"configuredFps\":\"24/1\""));assert(strstr(out,"\"guessedFps\":\"1000/1\""));assert(strstr(out,"\"audioFeedRejected\":0"));assert(strstr(out,"\"unloadCompleted\":true"));puts("OK: streaming worker pause/resume/stop");return 0;}
