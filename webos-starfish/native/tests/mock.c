#include <string.h>
#include <stddef.h>
#include <stdlib.h>
#include <stdio.h>
#include <assert.h>
typedef void (*CB)(int,long long,const char*,void*); static CB cb; static void *ctx; static long long last_v=-1,last_a=-1;static int full_tries;
void ctor(void*,const char*) __asm__("_ZN17StarfishMediaAPIsC1EPKc"); void ctor(void *a,const char*b){(void)a;(void)b;}
void dtor(void*) __asm__("_ZN17StarfishMediaAPIsD1Ev"); void dtor(void *a){(void)a;}
int load(void*,const char*,CB,void*) __asm__("_ZN17StarfishMediaAPIs4LoadEPKcPFvixS1_PvES2_"); int load(void*a,const char*b,CB c,void*d){(void)a;if(getenv("MOCK_DOLBY")){assert(strstr(b,"\"audio\":\"AC3 PLUS\""));assert(strstr(b,"\"immersive\":\"ATMOS\""));assert(strstr(b,"\"profileId\":5"));}else{assert(strstr(b,"\"audio\":\"AAC\""));assert(!strstr(b,"immersive"));assert(!strstr(b,"DolbyHdrInfo"));}assert(strstr(b,"\"needAudio\":true"));assert(strstr(b,"\"audioSync\":true"));last_v=last_a=-1;cb=c;ctx=d;cb(0x25,0,0,ctx);return 1;}
int play(void*) __asm__("_ZN17StarfishMediaAPIs4PlayEv"); int play(void*a){(void)a;cb(0x1a,0,0,ctx);return 1;}
void feed(void*,void*,const char*) __asm__("_ZN17StarfishMediaAPIs4FeedB5cxx11EPKc"); void feed(void*r,void*a,const char*b){(void)a;if(!strstr(b,"bufferAddr")||!strstr(b,"esData")) abort();const char*o="Ok";memcpy(r,&o,sizeof o);const char *p=strstr(b,"\"pts\":");assert(p);long long pts=atoll(p+6);if(strstr(b,"\"esData\":2")){assert(pts>last_a);last_a=pts;const char *q=strstr(b,"\"bufferAddr\":\"");assert(q);void *data=NULL;assert(sscanf(q+14,"%p",&data)==1);assert(data);unsigned char *h=data;assert(h[0]==255 && (h[1]&0xf0)==0xf0);if(getenv("MOCK_REFUSE")){const char *err="Rejected";memcpy(r,&err,sizeof err);return;}return;}if(getenv("MOCK_FULL")&&full_tries++<12){const char *err="BufferFull";memcpy(r,&err,sizeof err);return;}if(getenv("MOCK_FULL")&&last_v<0)assert(last_a>=0);assert(pts>last_v);if(getenv("MOCK_DOLBY")){long long k=((pts+1)*24+500000000)/1000000000;assert(!pts||k*1000000000/24==pts+1);}last_v=pts;cb(0,pts,0,ctx);cb(0x31,1,0,ctx);}
int unload(void*) __asm__("_ZN17StarfishMediaAPIs6UnloadEv"); int unload(void*a){(void)a;cb(0x17,0,0,ctx);return 1;}
int pause_sf(void*) __asm__("_ZN17StarfishMediaAPIs5PauseEv"); int pause_sf(void*a){(void)a;return 1;}

int seek_sf(void*,const char*) __asm__("_ZN17StarfishMediaAPIs4SeekEPKc"); int seek_sf(void*a,const char*b){(void)a;if(getenv("MOCK_NATIVE_REFUSE"))return 0;assert(atoll(b)>=0);last_v=last_a=-1;return 1;}
