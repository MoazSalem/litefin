/* SPDX-License-Identifier: GPL-3.0-or-later */
/* One isolated worker per playback, with owner token and heartbeat. */
#include <luna-service2/lunaservice.h>
#include <glib.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include "load_probe.h"
#include "container_source.h"
#include "usb_browser.h"
#include <stdlib.h>
#include "starfish_security.h"
#define SERVICE STARFISH_SERVICE_ID
static GMainLoop *loop;
static LSHandle *bus;
static LSMessage *pending;
static guint idle_timer, watchdog, lease_timer;
static bool attempted;
static gint64 heartbeat, stopping_at;
static char result[8192], session[33];
static bool reply(LSHandle *h, LSMessage *m,const char *json) {
    LSError e; LSErrorInit(&e); bool ok=LSMessageReply(h,m,json,&e); LSErrorFree(&e); return ok;
}
static gboolean hard_exit(gpointer data) { (void)data; _exit(0); return G_SOURCE_REMOVE; }
static gboolean idle_exit(gpointer data) { (void)data; idle_timer=0; g_main_loop_quit(loop); return G_SOURCE_REMOVE; }
static void touch_idle(void) { if(idle_timer)g_source_remove(idle_timer); idle_timer=g_timeout_add_seconds(20,idle_exit,NULL); }
static bool ping(LSHandle *h,LSMessage *m,void *data) { (void)data; if(!attempted)touch_idle(); return reply(h,m,"{\"returnValue\":true,\"protocol\":6,\"busy\":false}"); }
static void finish(const char *json) { if(pending){reply(bus,pending,json);LSMessageUnref(pending);pending=NULL;} g_timeout_add(300,hard_exit,NULL); }
static gboolean completed(gpointer data) { (void)data; if(watchdog){g_source_remove(watchdog);watchdog=0;} if(lease_timer){g_source_remove(lease_timer);lease_timer=0;} finish(result);return G_SOURCE_REMOVE; }
static gpointer worker(gpointer data) { (void)data; run_load_probe(result,sizeof result);g_idle_add(completed,NULL);return NULL; }
static gboolean timed_out(gpointer data) { (void)data;watchdog=0;request_control(2);finish("{\"returnValue\":false,\"stage\":\"watchdog\"}");return G_SOURCE_REMOVE; }
static gboolean lease(gpointer data) { (void)data; if(!pending){lease_timer=0;return G_SOURCE_REMOVE;} gint64 now=g_get_monotonic_time(); if(!stopping_at && now-heartbeat>30*G_USEC_PER_SEC){request_control(2);stopping_at=now;} if(stopping_at && now-stopping_at>20*G_USEC_PER_SEC){lease_timer=0;finish("{\"returnValue\":false,\"stage\":\"stop_timeout\"}");return G_SOURCE_REMOVE;} return G_SOURCE_CONTINUE; }
static bool owns(LSMessage *m) { char expected[64];snprintf(expected,sizeof expected,"{\"session\":\"%s\"}",session);const char *raw=LSMessageGetPayload(m);return pending&&raw&&!strcmp(raw,expected); }
static bool load_test(LSHandle *h,LSMessage *m,void *data) {
    (void)data; if(attempted)return reply(h,m,"{\"returnValue\":false,\"code\":\"busy\"}");
    const char *raw=LSMessageGetPayload(m);GMatchInfo *match=NULL;
    GRegex *rx=g_regex_new("^\\{\"url\":\"([^\"]{1,2047})\",\"audio\":(-?[0-9]{1,3}),\"startMs\":([0-9]{1,10}),\"session\":\"([a-f0-9]{32})\",\"authToken\":\"([A-Za-z0-9._~+/=\\-]{0,512})\"\\}$",0,0,NULL);
    bool valid=false;
    if(rx&&raw&&strlen(raw)<2850&&g_regex_match(rx,raw,0,&match)){
        gchar *url=g_match_info_fetch(match,1),*idx=g_match_info_fetch(match,2),*start=g_match_info_fetch(match,3),*id=g_match_info_fetch(match,4),*auth=g_match_info_fetch(match,5);
        gint64 ms=g_ascii_strtoll(start,NULL,10);
        char local[2048];
        int audio=(int)g_ascii_strtoll(idx,NULL,10);
        valid=ms<=2147483647LL && ((!strncmp(url,"http://",7) && container_select(url,audio,auth)) || (!strncmp(url,"usb:",4) && !*auth && usb_resolve(url+4,0,local,sizeof local) && container_select(local,audio,NULL)));
        if(valid){memcpy(session,id,33);set_initial_position(ms);}
        g_free(url);g_free(idx);g_free(start);g_free(id);g_free(auth);
    }
    if(match)g_match_info_free(match);if(rx)g_regex_unref(rx);
    if(!valid)return reply(h,m,"{\"returnValue\":false,\"code\":\"invalid_source\"}");
    attempted=true; if(idle_timer){g_source_remove(idle_timer);idle_timer=0;}LSMessageRef(m);pending=m;heartbeat=g_get_monotonic_time();watchdog=g_timeout_add_seconds(86420,timed_out,NULL);lease_timer=g_timeout_add_seconds(2,lease,NULL);
    GThread *t=g_thread_new("starfish-playback",worker,NULL);g_thread_unref(t);return true;
}
static bool status_test(LSHandle *h,LSMessage *m,void *data) { (void)data;if(!owns(m))return reply(h,m,"{\"returnValue\":false,\"code\":\"not_active\"}");heartbeat=g_get_monotonic_time();char status[55000];feed_status(status,sizeof status);return reply(h,m,status); }
static bool control(LSHandle *h,LSMessage *m,int cmd) { if(!owns(m))return reply(h,m,"{\"returnValue\":false,\"code\":\"not_active\"}");heartbeat=g_get_monotonic_time();int ok=request_control(cmd);if(ok&&cmd==2&&!stopping_at)stopping_at=heartbeat;return reply(h,m,ok?"{\"returnValue\":true}":"{\"returnValue\":false,\"code\":\"not_ready\"}"); }
static bool pause_test(LSHandle *h,LSMessage *m,void *d){(void)d;return control(h,m,1);}
static bool resume_test(LSHandle *h,LSMessage *m,void *d){(void)d;return control(h,m,0);}
static bool stop_test(LSHandle *h,LSMessage *m,void *d){(void)d;return control(h,m,2);}
static bool seek_to(LSHandle *h,LSMessage *m,void *d) {
    (void)d; const char *raw=LSMessageGetPayload(m);GMatchInfo *mi=NULL;GRegex *rx=g_regex_new("^\\{\"session\":\"([a-f0-9]{32})\",\"positionMs\":([0-9]{1,10})\\}$",0,0,NULL);int ok=0;
    if(pending&&raw&&strlen(raw)<128&&rx&&g_regex_match(rx,raw,0,&mi)){gchar *id=g_match_info_fetch(mi,1),*pos=g_match_info_fetch(mi,2);gint64 ms=g_ascii_strtoll(pos,NULL,10);if(!strcmp(id,session)&&ms<=2147483647LL){heartbeat=g_get_monotonic_time();ok=request_seek(ms);}g_free(id);g_free(pos);}
    if(mi)g_match_info_free(mi);if(rx)g_regex_unref(rx);return reply(h,m,ok?"{\"returnValue\":true}":"{\"returnValue\":false,\"code\":\"seek_rejected\"}");
}
static bool audio_to(LSHandle *h,LSMessage *m,void *d) {
    (void)d; const char *raw=LSMessageGetPayload(m);GMatchInfo *mi=NULL;GRegex *rx=g_regex_new("^\\{\"session\":\"([a-f0-9]{32})\",\"audio\":([0-9]{1,10})\\}$",0,0,NULL);int ok=0;
    if(pending&&raw&&strlen(raw)<128&&rx&&g_regex_match(rx,raw,0,&mi)){gchar *id=g_match_info_fetch(mi,1),*pos=g_match_info_fetch(mi,2);gint64 ms=g_ascii_strtoll(pos,NULL,10);if(!strcmp(id,session)&&ms<=255LL){heartbeat=g_get_monotonic_time();ok=request_audio((int)ms);}g_free(id);g_free(pos);}
    if(mi)g_match_info_free(mi);if(rx)g_regex_unref(rx);return reply(h,m,ok?"{\"returnValue\":true}":"{\"returnValue\":false,\"code\":\"audio_rejected\"}");
}
static bool usb_list(LSHandle *h,LSMessage *m,void *data){
    (void)data;if(!attempted)touch_idle();
    const char *raw=LSMessageGetPayload(m);GMatchInfo *mi=NULL;
    GRegex *rx=g_regex_new("^\\{\"token\":\"([a-f0-9]{0,2000})\"\\}$",0,0,NULL);
    char *out=NULL;
    if(raw&&strlen(raw)<2050&&rx&&g_regex_match(rx,raw,0,&mi)){
        gchar *token=g_match_info_fetch(mi,1);out=usb_browse(token);g_free(token);
    }
    if(mi)g_match_info_free(mi);if(rx)g_regex_unref(rx);
    bool ok=reply(h,m,out?out:"{\"returnValue\":false,\"code\":\"invalid_usb_request\"}");free(out);return ok;
}
/* Only expose guarded callbacks on LS2. A payload cannot declare its own identity. */
static bool reject_caller(LSHandle *h, LSMessage *m) {
    const char *method=LSMessageGetMethod(m);
    if (method && !strcmp(method, "ping")) {
        /* Bounded, sanitized self-identity for on-device verification only.
         * Do not include request payloads, URLs, tokens or session IDs. */
        const char *app = LSMessageGetApplicationID(m);
        const char *sender = LSMessageGetSenderServiceName(m);
        char a[128], b[128], json[400];
        snprintf(a,sizeof a,"%s",app?app:"");
        snprintf(b,sizeof b,"%s",sender?sender:"");
        g_strcanon(a,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-",'?');
        g_strcanon(b,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-",'?');
        snprintf(json,sizeof json,"{\"returnValue\":false,\"code\":\"unauthorized\",\"callerApp\":\"%s\",\"callerService\":\"%s\"}",a,b);
        return reply(h,m,json);
    }
    return reply(h,m,"{\"returnValue\":false,\"code\":\"unauthorized\"}");
}
#define GUARDED(callback) \
    static bool guarded_##callback(LSHandle *h, LSMessage *m, void *data) { \
        if (!starfish_caller_allowed(LSMessageGetApplicationID(m), LSMessageGetSenderServiceName(m))) \
            return reject_caller(h,m); \
        return callback(h,m,data); \
    }
GUARDED(usb_list)
GUARDED(ping)
GUARDED(load_test)
GUARDED(status_test)
GUARDED(pause_test)
GUARDED(resume_test)
GUARDED(stop_test)
GUARDED(seek_to)
GUARDED(audio_to)
static LSMethod methods[]={{"usbBrowse",guarded_usb_list,0},{"ping",guarded_ping,0},{"loadTest",guarded_load_test,0},{"status",guarded_status_test,0},{"pause",guarded_pause_test,0},{"resume",guarded_resume_test,0},{"stop",guarded_stop_test,0},{"seekTo",guarded_seek_to,0},{"audioTo",guarded_audio_to,0},{NULL,NULL,0}};
int main(void) {LSError e;LSErrorInit(&e);loop=g_main_loop_new(NULL,FALSE);if(!LSRegister(SERVICE,&bus,&e)||!LSRegisterCategory(bus,"/",methods,NULL,NULL,&e)||!LSGmainAttach(bus,loop,&e)){LSErrorPrint(&e,stderr);LSErrorFree(&e);if(bus)LSUnregister(bus,NULL);g_main_loop_unref(loop);return 1;}touch_idle();g_main_loop_run(loop);if(idle_timer)g_source_remove(idle_timer);LSUnregister(bus,NULL);g_main_loop_unref(loop);return 0;}
