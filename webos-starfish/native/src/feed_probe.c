/* SPDX-License-Identifier: GPL-3.0-or-later */
#define _POSIX_C_SOURCE 200809L
#include "load_probe.h"
#include "container_source.h"
#include "subtitle_snapshot.h"
#include "packet_buffer.h"
#include "video_bitrate.h"
#include <dlfcn.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <pthread.h>

typedef void (*EventCb)(int, long long, const char *, void *);
typedef void (*Ctor)(void *, const char *);
typedef void (*Dtor)(void *);
typedef int (*Load)(void *, const char *, EventCb, void *);
typedef int (*Unload)(void *);
typedef int (*Play)(void *);
typedef int (*Seek)(void *,const char *);
static atomic_int metadata_ready, native_seek_available, native_seek_count, restart_seek_count;
static pthread_mutex_t metadata_mutex=PTHREAD_MUTEX_INITIALIZER;
static atomic_int audio_target, audio_switch_count, seek_frame_base, seek_audio_base, format_audio_base;
static char live_format[2048], live_tracks[16384], live_subtitle_tracks[4096];
typedef int (*SetHdr)(void *,const char *);
typedef void (*Feed)(void *, void *, const char *);
typedef void (*Foreground)(void *);
static atomic_int stage, loaded, unloaded, events, err_event;
static atomic_llong duration_ms, timeline_base_ns;
static atomic_llong err_number, last_pts, presented_pts, displayed, dropped;
static atomic_int frames, playing;
/* The GLib/LS2 thread publishes requests; only the playback worker touches the firmware object. */
static atomic_int ready, want_pause, stop_requested, paused, sent_now, pause_count, resume_count, control_error;
static atomic_int pause_rc, resume_rc, audio_sent_now;
static atomic_int buffering, rebuffers, reader_error, queued_video_ms, queued_audio_ms;
static atomic_uint queued_bytes, peak_queue_bytes;
static atomic_ullong video_output_bitrate;
static void publish_buffer(BufferSnapshot q){
    atomic_store(&queued_bytes,(unsigned)q.bytes);
    atomic_store(&peak_queue_bytes,(unsigned)q.peak_bytes);
    atomic_store(&queued_video_ms,(int)q.span_ms[0]);atomic_store(&queued_audio_ms,(int)q.span_ms[1]);
    atomic_store(&reader_error,q.error);
}
static void append_buffer_status(char *out,size_t size){
    size_t n=strlen(out);if(!n||out[n-1]!='}'||n>=size)return;
    snprintf(out+n-1,size-n+1,",\"buffering\":%s,\"rebuffers\":%d,\"queuedVideoMs\":%d,\"queuedAudioMs\":%d,\"queuedBytes\":%u,\"peakQueueBytes\":%u,\"readerError\":%d,\"videoOutputBitrate\":%llu}",
        atomic_load(&buffering)?"true":"false",atomic_load(&rebuffers),atomic_load(&queued_video_ms),atomic_load(&queued_audio_ms),atomic_load(&queued_bytes),atomic_load(&peak_queue_bytes),atomic_load(&reader_error),(unsigned long long)atomic_load(&video_output_bitrate));
}
static atomic_llong absolute_target_ms, initial_position_ms;
void set_initial_position(long long ms){atomic_store(&initial_position_ms,ms);}
static atomic_int seek_available, seek_pending, seek_busy, seek_count, seek_rc, seek_target_ms, seek_applied_ms, seek_first_packet_ms;
static long long now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return (long long)t.tv_sec*1000+t.tv_nsec/1000000; }
int request_control(int cmd) {
    if (cmd == 2) {atomic_store(&stop_requested,1);return 1;}
    if (!atomic_load(&ready) || atomic_load(&stop_requested)) return 0;
    if (cmd == 3 || cmd == 4) {
        if (!atomic_load(&seek_available) || atomic_load(&paused) || atomic_load(&want_pause) || atomic_load(&seek_busy)) return 0;
        int expected=0;
        if (!atomic_compare_exchange_strong(&seek_pending,&expected,cmd)) return 0;
    } else {
        if (atomic_load(&seek_busy) || atomic_load(&seek_pending)) return 0;
        atomic_store(&want_pause,cmd == 1);
    }
    return 1;
}
int request_seek(long long ms) {
    if(ms<0 || !atomic_load(&ready) || !atomic_load(&seek_available) || atomic_load(&stop_requested) || atomic_load(&seek_busy) || atomic_load(&seek_pending))return 0;
    /* Single LS2 caller thread; publish target before command. */
    atomic_store(&absolute_target_ms,ms);int expected=0;
    return atomic_compare_exchange_strong(&seek_pending,&expected,5);
}
static const char *b(int value);
int request_audio(int ordinal){
    if(ordinal<0||ordinal>255||!atomic_load(&ready)||!atomic_load(&seek_available)||atomic_load(&stop_requested)||atomic_load(&seek_busy)||atomic_load(&seek_pending))return 0;
    atomic_store(&audio_target,ordinal);int expected=0;
    return atomic_compare_exchange_strong(&seek_pending,&expected,6);
}
void feed_status(char *out,size_t size) {
    int have=atomic_load(&metadata_ready);char format[2048];pthread_mutex_lock(&metadata_mutex);memcpy(format,live_format,sizeof format);pthread_mutex_unlock(&metadata_mutex);char cues[27000];subtitle_json_at(cues,sizeof cues,atomic_load(&presented_pts)/1000000LL);
    snprintf(out,size,"{\"returnValue\":true,\"ready\":%s,\"paused\":%s,\"pauseRequested\":%s,\"stopRequested\":%s,\"packetsAccepted\":%d,\"audioPacketsAccepted\":%d,\"pauseCount\":%d,\"resumeCount\":%d,\"controlError\":%s,\"seekAvailable\":%s,\"seekPending\":%s,\"seekCount\":%d,\"seekResult\":%d,\"seekTargetMs\":%d,\"positionMs\":%lld,\"durationMs\":%lld,\"frameReady\":%d,\"errorEvent\":%s,\"errorNumber\":%lld,\"stage\":%d,\"nativeSeekAvailable\":%s,\"nativeSeekCount\":%d,\"restartSeekCount\":%d,\"seekAppliedMs\":%d,\"format\":%s,\"audioTracks\":%s,\"subtitleTracks\":%s,\"subtitleCues\":%s,\"droppedReported\":%lld,\"presentedMs\":%lld,\"audioSwitchAvailable\":%s,\"audioSwitchCount\":%d,\"seekFrameBase\":%d,\"seekAudioBase\":%d,\"formatAudioBase\":%d}",
        atomic_load(&ready)?"true":"false",atomic_load(&paused)?"true":"false",atomic_load(&want_pause)?"true":"false",atomic_load(&stop_requested)?"true":"false",atomic_load(&sent_now),atomic_load(&audio_sent_now),atomic_load(&pause_count),atomic_load(&resume_count),atomic_load(&control_error)?"true":"false",atomic_load(&seek_available)?"true":"false",(atomic_load(&seek_pending)||atomic_load(&seek_busy))?"true":"false",atomic_load(&seek_count),atomic_load(&seek_rc),atomic_load(&seek_target_ms),(long long)atomic_load(&last_pts)/1000000LL,(long long)atomic_load(&duration_ms),atomic_load(&frames),atomic_load(&err_event)?"true":"false",(long long)atomic_load(&err_number),atomic_load(&stage),b(atomic_load(&native_seek_available)),atomic_load(&native_seek_count),atomic_load(&restart_seek_count),atomic_load(&seek_applied_ms),have?format:"null",have?live_tracks:"[]",have?live_subtitle_tracks:"[]",cues,(long long)atomic_load(&dropped),(long long)atomic_load(&presented_pts)/1000000LL,b(atomic_load(&seek_available)),atomic_load(&audio_switch_count),atomic_load(&seek_frame_base),atomic_load(&seek_audio_base),atomic_load(&format_audio_base));
    append_buffer_status(out,size);
}
static const char *stages[] = {"not_started","library","constructor","load","wait_load","feed","observe","unload","wait_unload","destructor","done"};
const char *feed_stage(void) { int s = atomic_load(&stage); return stages[s >= 0 && s <= 10 ? s : 0]; }
static void callback(int type, long long num, const char *str, void *ctx) {
    (void)ctx;
    atomic_fetch_add(&events, 1);
    if (type == 0x25 || (str && (strstr(str,"loadCompleted") || strstr(str,"\"loaded\"")))) atomic_store(&loaded, 1);
    if (type == 0x17) atomic_store(&unloaded, 1);
    if (type == 0) { atomic_store(&presented_pts,num+atomic_load(&timeline_base_ns));atomic_store(&last_pts,atomic_load(&presented_pts)); atomic_fetch_add(&frames,1); }
    if (type == 0x1a) atomic_store(&playing,1);
    if (type == 0x31 && num >= 0) atomic_fetch_add(&displayed,num);
    if (type == 0x30 && num >= 0) atomic_fetch_add(&dropped,num);
    if (type == 18) { atomic_store(&err_number, num); atomic_store(&err_event, 1); }
}
static void delay(void) { const struct timespec t = {0, 100000000L}; nanosleep(&t, NULL); }
/* Only the playback thread calls the firmware. User pause and automatic
 * rebuffer hold are separate, so buffering does not change user intent. */
static int apply_pause(void *object,Play pause,Play play,int hold,int *backend_paused){
    int user=atomic_load(&want_pause),effective=user||hold;
    if(effective!=*backend_paused){
        int rc=(effective?pause(object):play(object))&0xff;
        if(!rc){atomic_store(&control_error,1);return 0;}
        *backend_paused=effective;
    }
    int old=atomic_exchange(&paused,user);
    if(user!=old){atomic_store(user?&pause_rc:&resume_rc,1);atomic_fetch_add(user?&pause_count:&resume_count,1);}
    return 1;
}
static void short_wait(void){const struct timespec t={0,5000000L};nanosleep(&t,NULL);}
static const char *b(int value) { return value ? "true" : "false"; }
static int build_payload(char *payload,size_t payload_size,const char *window_id,MediaInfo m){
    char codecs[128],extra[256]="";
    snprintf(codecs,sizeof codecs,"\"video\":\"%s\"%s%s%s",m.hevc?"H265":"H264",m.audio?",\"audio\":\"":"",m.audio?m.audio:"",m.audio?"\"":"");
    if(m.dv_profile>=0)snprintf(extra,sizeof extra,",\"DolbyHdrInfo\":{\"trackType\":\"single\",\"encryptionType\":\"clear\",\"profileId\":%d}",m.dv_profile);
    if(m.audio&&!strcmp(m.audio,"AC3 PLUS")){size_t z=strlen(extra);snprintf(extra+z,sizeof extra-z,",\"ac3PlusInfo\":{\"channels\":%d,\"frequency\":%g}",m.audio_channels,m.audio_rate/1000.0);}
    /* Only for a track that is Atmos: declared on any other one it can stall the audio. */
    if(m.audio_atmos){size_t z=strlen(extra);snprintf(extra+z,sizeof extra-z,",\"immersive\":\"ATMOS\"");}
    return snprintf(payload,payload_size,
        "{\"args\":[{\"mediaTransportType\":\"BUFFERSTREAM\",\"option\":{"
        "\"appId\":\"org.litefin.starfish\",\"windowId\":\"%s\","
        "\"externalStreamingInfo\":{\"contents\":{\"codec\":{%s},"
        "\"esInfo\":{\"pauseAtDecodeTime\":false,\"ptsToDecode\":0,\"seperatedPTS\":true,\"videoFpsValue\":%d,\"videoFpsScale\":%d},"
        "\"format\":\"RAW\",\"provider\":\"wnk\"%s},\"streamQualityInfo\":true,\"streamQualityInfoNonFlushable\":true,"
        "\"audioSync\":%s,\"restartStreaming\":false,\"bufferingCtrInfo\":{\"bufferMaxLevel\":0,\"bufferMinLevel\":0,"
        "\"preBufferByte\":0,\"qBufferLevelAudio\":0,\"qBufferLevelVideo\":0,\"srcBufferLevelAudio\":{\"minimum\":1,\"maximum\":1048576},"
        "\"srcBufferLevelVideo\":{\"minimum\":1,\"maximum\":8388608}}},\"needAudio\":%s,\"queryPosition\":false,\"lowDelayMode\":%s,"
        "\"transmission\":{\"contentsType\":\"LIVE\"},\"adaptiveStreaming\":{\"audioOnly\":false,\"adaptiveResolution\":true,"
        "\"maxWidth\":%d,\"maxHeight\":%d,\"maxFrameRate\":%d}}}]}",
        window_id,codecs,m.fps_num,m.fps_den,extra,b(m.audio!=NULL),b(m.audio!=NULL),b(m.audio==NULL),m.hevc?3840:1920,m.hevc?2160:1080,m.hevc?60:(m.fps_num+m.fps_den-1)/m.fps_den);
}
int run_feed_source(const char *window_id, char *out, size_t size, ContainerSource *source) {
    char payload[3072];
    MediaInfo m=container_info();atomic_store(&duration_ms,m.duration_ms);
    VideoBitrate video_bitrate={0};
    atomic_store(&video_output_bitrate,0);
    pthread_mutex_lock(&metadata_mutex);container_rate_json(live_format,sizeof live_format);pthread_mutex_unlock(&metadata_mutex);container_tracks_json(live_tracks,sizeof live_tracks);container_subtitle_tracks_json(live_subtitle_tracks,sizeof live_subtitle_tracks);atomic_store(&metadata_ready,1);
    if(atomic_load(&initial_position_ms)>0 && (!m.seekable || m.duration_ms<=0)){container_close(source);snprintf(out,size,"{\"returnValue\":false,\"stage\":\"resume_not_seekable\"}");return 1;}
    /* Seek the demuxer before creating the first firmware decoder. A resumed
       session must not load/play/unload an empty decoder just to seek. */
    MediaPacket initial_packet;
    long long initial_base=0, initial_landing=0;
    int have_initial=0;
    if(atomic_load(&initial_position_ms)>0){
        long long target=atomic_load(&initial_position_ms);
        if(target>=m.duration_ms)target=m.duration_ms>1000?m.duration_ms-1000:0;
        atomic_store(&seek_target_ms,(int)target);
        int seek_demux=container_seek(source,target,&initial_packet);
        if(seek_demux<=0){container_close(source);snprintf(out,size,"{\"returnValue\":false,\"stage\":\"initial_seek\",\"demuxResult\":%d,\"seekTargetMs\":%lld}",seek_demux,target);return 1;}
        initial_base=initial_packet.pace_ns<initial_packet.pts_ns?initial_packet.pace_ns:initial_packet.pts_ns;
        initial_landing=initial_packet.pts_ns/1000000LL;
        have_initial=1;
    }
    int n=build_payload(payload,sizeof payload,window_id,m);
    if(n<0 || (size_t)n>=sizeof payload){container_close(source);snprintf(out,size,"{\"returnValue\":false,\"stage\":\"payload\"}");return 1;}
    atomic_store(&stage,1);
    void *lib = dlopen("libplayerAPIs.so.1", RTLD_NOW | RTLD_GLOBAL);
    if (!lib) { container_close(source); snprintf(out,size,"{\"returnValue\":false,\"stage\":\"library\",\"libraryLoaded\":false}"); return 1; }
    Ctor ctor = (Ctor)dlsym(lib,"_ZN17StarfishMediaAPIsC1EPKc");
    Dtor dtor = (Dtor)dlsym(lib,"_ZN17StarfishMediaAPIsD1Ev");
    Load load = (Load)dlsym(lib,"_ZN17StarfishMediaAPIs4LoadEPKcPFvixS1_PvES2_");
    Unload unload = (Unload)dlsym(lib,"_ZN17StarfishMediaAPIs6UnloadEv");
    Play play = (Play)dlsym(lib,"_ZN17StarfishMediaAPIs4PlayEv");
    Play pause = (Play)dlsym(lib,"_ZN17StarfishMediaAPIs5PauseEv");
    Seek seek=(Seek)dlsym(lib,"_ZN17StarfishMediaAPIs4SeekEPKc");
    atomic_store(&native_seek_available,seek!=NULL && m.seekable);
    atomic_store(&timeline_base_ns,initial_base);
    atomic_store(&seek_available,m.seekable&&m.duration_ms>0);
    atomic_store(&seek_rc,-1);
    atomic_store(&seek_first_packet_ms,-1);
    Feed feed = (Feed)dlsym(lib,"_ZN17StarfishMediaAPIs4FeedB5cxx11EPKc");
    Foreground foreground = (Foreground)dlsym(lib,"_ZN17StarfishMediaAPIs16notifyForegroundEv");
    if (!play || !pause || !feed) { container_close(source); snprintf(out,size,"{\"returnValue\":false,\"stage\":\"feed_symbols\"}"); return 1; }
    if (!ctor || !dtor || !load || !unload) { container_close(source); snprintf(out,size,"{\"returnValue\":false,\"stage\":\"symbols\",\"libraryLoaded\":true,\"ctor\":%s,\"load\":%s,\"unload\":%s,\"dtor\":%s}",b(ctor!=NULL),b(load!=NULL),b(unload!=NULL),b(dtor!=NULL)); return 1; }
    void *object = NULL;
    if (posix_memalign(&object,16,65536)) { container_close(source); snprintf(out,size,"{\"returnValue\":false,\"stage\":\"allocation\"}"); return 1; }
    char rates[1024];
    memset(object,0,65536);
    PacketBuffer *queue=pb_create(source,m.audio!=NULL);
    if(!queue||pb_start(queue,have_initial?&initial_packet:NULL,m.audio!=NULL)<0){
        pb_destroy(queue);free(object);container_close(source);
        snprintf(out,size,"{\"returnValue\":false,\"stage\":\"packet_buffer\"}");return 1;
    }
    atomic_store(&buffering,1);
    atomic_store(&stage,2); ctor(object,NULL);
    if (foreground) foreground(object);
    atomic_store(&stage,3); int rc = load(object,payload,callback,NULL) & 0xff;
    int hdr_rc=-1;
    const char *hdr=container_hdr();
    SetHdr set_hdr=(SetHdr)dlsym(lib,"_ZN17StarfishMediaAPIs10setHdrInfoEPKc");
    if(rc&&set_hdr&&hdr&&*hdr)hdr_rc=set_hdr(object,hdr)&0xff;
    unsigned long long bytes=0;
    int urc = -1, destroyed = 0, complete_before_unload = 0, object_live=1;
    int sent=0, full=0, rejected=0, play_rc=-1;
    int audio_sent=0,audio_full=0,audio_rejected=0,demux_rc=0;
    long long seek_first_audio_us=-1;
    atomic_store(&pause_rc,-1);atomic_store(&resume_rc,-1);
    const char *end_reason="not_played";
    if (rc) {
        atomic_store(&stage,4);
        for (int i=0;i<50 && !atomic_load(&loaded) && !atomic_load(&err_event);i++) delay();
        complete_before_unload = atomic_load(&loaded);
        if (complete_before_unload && !atomic_load(&err_event) && !atomic_load(&stop_requested)) {
            atomic_store(&stage,5);
            play_rc=play(object)&0xff;
            if (play_rc) {
                /* Phase3D reader / per-lane queues / priming / hysteresis.
                 * FFmpeg and conversion run on reader; firmware calls remain serial. */
                long long deadline=now_ms()+86400000LL, origin=0, hold_at=0;
                long long accepted_pts[2]={-1,-1},retry_at[2]={0,0},full_since[2]={0,0};
                long long drain_at=0;
                int priming=1,rebuffer=0,backend_paused=0;
                MediaPacket packet;
                atomic_store(&ready,1);
                int eof=0, after_seek=have_initial; long long seek_floor=have_initial?initial_packet.pts_ns:0, feed_base=initial_base;
                if(have_initial){
                    atomic_store(&last_pts,initial_packet.pts_ns);
                    atomic_store(&seek_applied_ms,(int)initial_landing);atomic_store(&seek_first_packet_ms,(int)initial_landing);
                }
                while(!atomic_load(&stop_requested)&&!atomic_load(&err_event)&&!atomic_load(&control_error)&&now_ms()<deadline){
                    int req=0;
                    if(atomic_load(&seek_pending)){atomic_store(&seek_busy,1);req=atomic_exchange(&seek_pending,0);}
                    if(req){
                        atomic_store(&seek_busy,1);
                        long long target=req==5?atomic_load(&absolute_target_ms):atomic_load(&last_pts)/1000000LL+(req==6?0:req==3?10000:-10000);
                        if(target<0)target=0;
                        if(target>=m.duration_ms)target=m.duration_ms>1000?m.duration_ms-1000:0;
                        if(target>2147483647LL)target=2147483647LL;
                        atomic_store(&seek_target_ms,(int)target);
                        pb_park(queue);pb_clear(queue);
                        video_bitrate_reset(&video_bitrate);
                        atomic_store(&video_output_bitrate,0);
                        priming=1;rebuffer=0;atomic_store(&buffering,1);
                        origin=hold_at=drain_at=0;
                        accepted_pts[0]=accepted_pts[1]=-1;
                        retry_at[0]=retry_at[1]=full_since[0]=full_since[1]=0;
                        if(req==6){
                            // Same demuxer/URL and Wayland window; only audio codec state changes.
                            demux_rc=container_switch_audio(source,atomic_load(&audio_target));
                            if(demux_rc<0){atomic_store(&seek_busy,0);atomic_store(&control_error,1);break;}
                            m=container_info();atomic_store(&format_audio_base,atomic_load(&audio_sent_now));int len=build_payload(payload,sizeof payload,window_id,m);
                            if(len<0||(size_t)len>=sizeof payload){atomic_store(&seek_busy,0);atomic_store(&control_error,1);break;}
                            pthread_mutex_lock(&metadata_mutex);container_rate_json(live_format,sizeof live_format);pthread_mutex_unlock(&metadata_mutex);
                        }
                        demux_rc=container_seek(source,target,&packet);
                        if(demux_rc>0){
                            long long landing=packet.pts_ns/1000000LL;
                            /* Standalone Starfish issues Seek immediately before the next keyframe,
                               on the same worker as Feed, using the content timestamp. */
                            int native_ok=0;
                            if(req!=6 && seek && atomic_load(&native_seek_available)){
                                char millis[32];snprintf(millis,sizeof millis,"%lld",landing);
                                native_ok=seek(object,millis)&0xff;
                                if(native_ok){
                                    feed_base=0;atomic_store(&timeline_base_ns,0);
                                    atomic_fetch_add(&native_seek_count,1);
                                }else atomic_store(&native_seek_available,0);
                            }
                            if(!native_ok){
                            /* Fallback for missing/refused firmware Seek. */
                            if(req!=6)atomic_fetch_add(&restart_seek_count,1);
                            atomic_store(&unloaded,0);
                            int ok=unload(object)&0xff;
                            for(int i=0;i<50 && ok && !atomic_load(&unloaded);i++)delay();
                            if(!ok||!atomic_load(&unloaded)){atomic_store(&control_error,1);atomic_store(&seek_rc,0);atomic_store(&seek_busy,0);break;}
                            dtor(object);object_live=0;
                            if(atomic_load(&stop_requested)){atomic_store(&seek_busy,0);break;}
                            memset(object,0,65536);
                            atomic_store(&loaded,0);atomic_store(&unloaded,0);atomic_store(&playing,0);
                            feed_base=packet.pace_ns<packet.pts_ns?packet.pace_ns:packet.pts_ns;
                            atomic_store(&timeline_base_ns,feed_base);
                            ctor(object,NULL);object_live=1;
                            if(foreground)foreground(object);
                            ok=load(object,payload,callback,NULL)&0xff;
                            if(ok&&set_hdr&&hdr&&*hdr)hdr_rc=set_hdr(object,hdr)&0xff;
                            for(int i=0;i<50 && ok && !atomic_load(&loaded) && !atomic_load(&err_event);i++)delay();
                            ok=ok&&atomic_load(&loaded)&&!atomic_load(&err_event);
                            if(ok&&!atomic_load(&stop_requested))ok=play(object)&0xff;
                            atomic_store(&seek_rc,ok);atomic_fetch_add(&seek_count,1);
                            if(!ok){atomic_store(&control_error,1);atomic_store(&seek_busy,0);break;}
                            backend_paused=0;atomic_store(&paused,0);
                            }
                            if(native_ok){atomic_store(&seek_rc,1);atomic_fetch_add(&seek_count,1);}
                            atomic_store(&seek_frame_base,atomic_load(&frames));
                            atomic_store(&seek_audio_base,atomic_load(&audio_sent_now));
                            if(req==6){atomic_store(&format_audio_base,atomic_load(&audio_sent_now));atomic_fetch_add(&audio_switch_count,1);}
                            atomic_store(&last_pts,packet.pts_ns);
                            atomic_store(&seek_applied_ms,(int)landing);atomic_store(&seek_first_packet_ms,(int)landing);
                            seek_floor=packet.pts_ns;after_seek=1;seek_first_audio_us=-1;
                        }
                        if(demux_rc>0)demux_rc=pb_start(queue,&packet,m.audio!=NULL);
                        atomic_store(&seek_busy,0);
                        if(demux_rc<0){atomic_store(&control_error,1);break;}
                        continue;
                    }
                    BufferSnapshot q=pb_snapshot(queue);publish_buffer(q);
                    if(q.error){demux_rc=q.error;break;}
                    /* Do not retain pre-keyframe audio from the old timeline. */
                    if(after_seek){
                        const MediaPacket *a=pb_peek(queue,1);
                        if(a&&a->pts_ns<seek_floor){pb_pop(queue,1);continue;}
                    }
                    long long now=now_ms();
                    long long pos=origin?(hold_at?hold_at:now)-origin:0;
                    if(!priming&&!rebuffer&&!q.done&&!q.pressure&&origin&&!atomic_load(&want_pause)){
                        for(int i=0;i<(m.audio?2:1);i++){
                            if(q.empty[i]&&accepted_pts[i]/1000000LL-pos<PB_REBUFFER_LOW_MS){
                                rebuffer=1;atomic_fetch_add(&rebuffers,1);break;
                            }
                        }
                    }
                    if(rebuffer&&pb_primed(q,m.audio!=NULL,1))rebuffer=0;
                    if(priming&&pb_primed(q,m.audio!=NULL,0))priming=0;
                    atomic_store(&buffering,priming||rebuffer);
                    if(!apply_pause(object,pause,play,rebuffer,&backend_paused))break;
                    if(backend_paused){
                        if(!hold_at)hold_at=now;
                        short_wait();continue;
                    }
                    if(hold_at){
                        long long elapsed=now-hold_at;
                        if(origin)origin+=elapsed;
                        if(drain_at)drain_at+=elapsed;
                        for(int i=0;i<2;i++){if(full_since[i])full_since[i]+=elapsed;if(retry_at[i])retry_at[i]+=elapsed;}
                        hold_at=0;
                    }
                    if(priming){short_wait();continue;}
                    const MediaPacket *heads[2]={pb_peek(queue,0),pb_peek(queue,1)};
                    if(!heads[0]&&!heads[1]){
                        if(q.done){
                            /* Feed can run up to one second ahead of presentation.
                             * Keep the decoder alive through the queued tail, and
                             * continue handling stop/seek/pause during this drain. */
                            if(!drain_at)drain_at=now+PB_LEAD_MS+500;
                            if(now>=drain_at){eof=1;break;}
                        }
                        short_wait();continue;
                    }
                    if(!origin){
                        const MediaPacket *first=heads[0]?heads[0]:heads[1];
                        origin=now-first->pace_ns/1000000LL;
                    }
                    int lane=-1;
                    for(int i=0;i<2;i++){
                        if(!heads[i]||now<retry_at[i]||now+PB_LEAD_MS<origin+heads[i]->pace_ns/1000000LL)continue;
                        if(lane<0||heads[i]->pace_ns<heads[lane]->pace_ns)lane=i;
                    }
                    if(lane<0){short_wait();continue;}
                    packet=*heads[lane];
                    if(after_seek&&lane==1&&packet.pts_ns<seek_floor){pb_pop(queue,lane);continue;}
                    /* No firmware calls or data pointers survive a queue pop. */
                    if(atomic_load(&seek_pending)||atomic_load(&stop_requested))continue;
                    long long feed_pts=packet.pts_ns>=feed_base?packet.pts_ns-feed_base:0;
                    /* The TV looks up each picture's Dolby Vision metadata by its exact 90 kHz time, and
                     * its own rounding can end one tick late. Profile 5 then pulses in brightness; one
                     * nanosecond less avoids it (measured by the Plyn project). */
                    if(lane==0&&m.dv_profile==5&&feed_pts>0)feed_pts--;
                    char json[160];snprintf(json,sizeof json,"{\"bufferAddr\":\"%p\",\"bufferSize\":%u,\"pts\":%lld,\"esData\":%d}",(const void*)packet.data,packet.size,feed_pts,packet.type);
                    _Alignas(8) unsigned char reply[32]={0};feed(reply,object,json);
                    const char *r=NULL;memcpy(&r,reply,sizeof r);
                    if(r&&strstr(r,"BufferFull")){
                        if(lane==0)full++;else audio_full++;
                        if(!full_since[lane])full_since[lane]=now;
                        /* A blocked lane never prevents feeding the other. */
                        retry_at[lane]=now+20;
                        if(now-full_since[lane]>10000){if(lane==0)rejected++;else audio_rejected++;break;}
                        continue;
                    }
                    if(!r||!strstr(r,"Ok")){if(lane==0)rejected++;else audio_rejected++;break;}
                    full_since[lane]=retry_at[lane]=0;
                    if(lane==0){
                        sent++;atomic_store(&sent_now,sent);
                        /* Only bytes accepted by Feed, after Annex B / Dolby Vision processing. */
                        uint64_t bitrate=video_bitrate_accept(&video_bitrate,packet.size,packet.pace_ns);
                        atomic_store(&video_output_bitrate,bitrate);
                    }else{audio_sent++;atomic_store(&audio_sent_now,audio_sent);}
                    bytes+=packet.size;
                    if(packet.pts_ns>accepted_pts[lane])accepted_pts[lane]=packet.pts_ns;
                    if(after_seek&&lane==1){seek_first_audio_us=packet.pts_ns/1000;after_seek=0;}
                    if(atomic_load(&initial_position_ms)>0&&atomic_load(&seek_count)==0&&lane==0){atomic_store(&seek_rc,1);atomic_fetch_add(&seek_count,1);}
                    pb_pop(queue,lane);
                }
                atomic_store(&ready,0);
                end_reason=atomic_load(&stop_requested)?"user_stop":atomic_load(&control_error)?"control_error":atomic_load(&err_event)?"engine_error":demux_rc<0?"demux_error":eof?"clip_end":now_ms()>=deadline?"time_limit":"feed_incomplete";
                atomic_store(&stage,6);

            }
        }
        publish_buffer(pb_snapshot(queue));pb_destroy(queue);queue=NULL;atomic_store(&buffering,0);atomic_store(&queued_bytes,0);atomic_store(&queued_video_ms,0);atomic_store(&queued_audio_ms,0);
        if(object_live){
        atomic_store(&unloaded,0);
        atomic_store(&stage,7); urc = unload(object) & 0xff;
        atomic_store(&stage,8);
        for (int i=0;i<30 && !atomic_load(&unloaded);i++) delay();
        if (atomic_load(&unloaded)) { atomic_store(&stage,9); dtor(object); destroyed=1; }
        }else destroyed=1;
    }
    if(queue){publish_buffer(pb_snapshot(queue));pb_destroy(queue);atomic_store(&buffering,0);}
    container_rate_json(rates,sizeof rates);
    if(!rc || destroyed)container_close(source);
    /* Leave object/library allocation until the isolated service exits. */
    atomic_store(&stage,10);
    snprintf(out,size,"{\"returnValue\":%s,\"container\":\"MKV/MP4\",\"frameRateDiagnostic\":%s,\"hdrInfoResult\":%d,\"bytesAccepted\":%llu,\"demuxResult\":%d,\"loadCompleted\":%s,\"playResult\":%d,\"playingEvent\":%s,\"packetsAccepted\":%d,\"audioPacketsAccepted\":%d,\"audioBufferFull\":%d,\"audioFeedRejected\":%d,\"bufferFull\":%d,\"feedRejected\":%d,\"frameReady\":%d,\"lastPtsNs\":%lld,\"displayedReported\":%lld,\"droppedReported\":%lld,\"errorEvent\":%s,\"errorNumber\":%lld,\"unloadResult\":%d,\"unloadCompleted\":%s,\"destructorReturned\":%s,\"windowIdPassedToLoad\":true,\"pauseCount\":%d,\"resumeCount\":%d,\"pauseResult\":%d,\"resumeResult\":%d,\"controlError\":%s,\"seekAvailable\":%s,\"seekCount\":%d,\"seekResult\":%d,\"seekTargetMs\":%d,\"seekAppliedMs\":%d,\"seekFirstPacketMs\":%d,\"seekFirstAudioUs\":%lld,\"endReason\":\"%s\"}",b(complete_before_unload&&play_rc>0&&sent>0&&!rejected&&!audio_rejected&&!atomic_load(&err_event)&&!atomic_load(&control_error)&&demux_rc>=0&&(m.dv_source!=7||strstr(rates,"\"rpuConverted\":0,")==NULL)&&destroyed&&strcmp(end_reason,"feed_incomplete")&&(!m.audio||audio_sent>0)),rates,hdr_rc,bytes,demux_rc,b(complete_before_unload),play_rc,b(atomic_load(&playing)),sent,audio_sent,audio_full,audio_rejected,full,rejected,atomic_load(&frames),(long long)atomic_load(&last_pts),(long long)atomic_load(&displayed),(long long)atomic_load(&dropped),b(atomic_load(&err_event)),(long long)atomic_load(&err_number),urc,b(atomic_load(&unloaded)),b(destroyed),atomic_load(&pause_count),atomic_load(&resume_count),atomic_load(&pause_rc),atomic_load(&resume_rc),b(atomic_load(&control_error)),b(atomic_load(&seek_available)),atomic_load(&seek_count),atomic_load(&seek_rc),atomic_load(&seek_target_ms),atomic_load(&seek_applied_ms),atomic_load(&seek_first_packet_ms),seek_first_audio_us,end_reason);
    append_buffer_status(out,size);
    return destroyed;
}
int run_feed_probe(const char *window_id,char *out,size_t size){ContainerSource *source=container_open();if(!source){container_error_json(out,size);return 1;}return run_feed_source(window_id,out,size,source);}
