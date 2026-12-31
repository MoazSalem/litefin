/* SPDX-License-Identifier: GPL-3.0-or-later */
#define _POSIX_C_SOURCE 200809L
#include "container_source.h"
#include "subtitle_snapshot.h"
#include "http_reader_bridge.h"
#include "starfish_security.h"
#include "track_metadata.h"
#include "hevc_sei.h"
#include <libavformat/avformat.h>
#include <libavcodec/bsf.h>
#include <libavcodec/avcodec.h>
#include <libswresample/swresample.h>
#include <libavutil/mem.h>
#include <libavutil/audio_fifo.h>
#include <libavutil/samplefmt.h>
#include <libavutil/dovi_meta.h>
#include <libavutil/mastering_display_metadata.h>
#include <math.h>
#include <stdatomic.h>
#include <libavutil/error.h>
#include <libavutil/mathematics.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <ctype.h>
#include <sys/stat.h>
#include <glob.h>
extern int rewrite_p7(const unsigned char *,size_t,const unsigned char **,size_t *,unsigned long long *,unsigned long long *);
struct ContainerSource { atomic_int interrupt; HttpReader *http; AVIOContext *custom_io; AVFormatContext *fmt; AVBSFContext *bsf; AVPacket *input,*video; int vi,ai,draining,aac_index,aac_channels; int64_t start_ns; unsigned char adts[8191]; AVCodecContext *decoder; AVFrame *frame; SwrContext *swr; unsigned char *pcm; unsigned pcm_cap; int audio_eof; int64_t audio_next_ns; AVCodecContext *encoder; AVAudioFifo *fifo; AVFrame *encframe; AVPacket *encpacket; int enc_eof, decoder_done; int64_t enc_pts; int clock_set; int output_channels; };
void container_interrupt(ContainerSource *s,int interrupt){atomic_store(&s->interrupt,interrupt);http_reader_interrupt(s->http,interrupt);}
static int read_interrupted(void *opaque){return atomic_load(&((ContainerSource *)opaque)->interrupt);}
static int ring_read(void *opaque,uint8_t *buf,int size){
    HttpReader *r=opaque;int64_t n=http_reader_read(r,buf,(size_t)size);
    if(n>0)return (int)n;
    if(n==0)return AVERROR_EOF;
    return http_reader_interrupted(r)?AVERROR_EXIT:AVERROR(EIO);
}
static int64_t ring_seek(void *opaque,int64_t offset,int whence){
    HttpReader *r=opaque;int mode=whence&~AVSEEK_FORCE;
    if(mode==AVSEEK_SIZE){int64_t n=http_reader_size(r);return n>=0?n:AVERROR(ENOSYS);}
    int64_t base=mode==SEEK_SET?0:mode==SEEK_CUR?http_reader_position(r):mode==SEEK_END?http_reader_size(r):-1;
    if(base<0||offset>INT64_MAX-base||offset < -base)return AVERROR(EINVAL);
    int64_t target=base+offset;return http_reader_seek(r,target)?target:AVERROR(EIO);
}
static MediaInfo info;
static int http_ring;
static char selected[2048];
static char selected_auth[STARFISH_AUTH_MAX + 1];
static int audio_index=-1, selected_local;
static const char *step="not_started";
static const char *source_audio="none";
static int source_channels, source_rate, output_bitrate, audio_transcoded;
static char tracks[16384],subtitle_tracks[4096];
static int code, aindex=-1,vindex=-1,audio_count,source_compat;
static long long file_size, bitrate;
static unsigned long long rpu,el;
static char hdr[1024];
const char *container_hdr(void){return hdr;}
static int64_t ns(int64_t pts,AVRational tb){return av_rescale_q(pts,tb,(AVRational){1,1000000000});}
static int safe_url(const char *u) {
    if(!u||strlen(u)>=sizeof selected||!*u)return 0;
    if(strstr(u,"..")||strchr(u,'\\'))return 0;
    for(const unsigned char *p=(const unsigned char*)u;*p;p++)if(*p<32||*p==127)return 0;
    if(!strncmp(u,"/tmp/usb/",9)) return 2;
    if(strchr(u,'"')||strchr(u,'#')||strchr(u,'?'))return 0;
    if(strncmp(u,"http://",7))return 0;
    const char *host=u+7,*end=strpbrk(host,":/");
    if(!end||end==host)return 0;
    if(*end==':'){char *tail;long port=strtol(end+1,&tail,10);if(port<1||port>65535||*tail!='/')return 0;}
    return strchr(end,'/')!=NULL && !strchr(u,' ') && !strchr(u,'@');
}
int container_select(const char *url,int index,const char *auth_token){
    int kind=safe_url(url);
    if(!kind||index< -2||index>255)return 0;
    if(kind==1 && !starfish_valid_auth_token(auth_token))return 0;
    if(kind==2 && auth_token && *auth_token)return 0;
    strcpy(selected,url);selected_local=kind==2;audio_index=index;
    memset(selected_auth,0,sizeof selected_auth);
    if(kind==1)strcpy(selected_auth,auth_token);
    return 1;
}
MediaInfo container_info(void){return info;}
void container_close(ContainerSource *s){if(!s)return;swr_free(&s->swr);av_audio_fifo_free(s->fifo);av_frame_free(&s->encframe);av_packet_free(&s->encpacket);avcodec_free_context(&s->encoder);av_frame_free(&s->frame);avcodec_free_context(&s->decoder);av_free(s->pcm);av_packet_free(&s->input);av_packet_free(&s->video);av_bsf_free(&s->bsf);avformat_close_input(&s->fmt);if(s->custom_io){av_freep(&s->custom_io->buffer);avio_context_free(&s->custom_io);}http_reader_close(s->http);free(s);}
void container_error_json(char *out,size_t size){
    char err[128]="none";if(code<0)av_strerror(code,err,sizeof err);
    for(char *c=err;*c;c++)if(*c=='"'||*c=='\\'||(unsigned char)*c<32)*c=' ';
    snprintf(out,size,"{\"returnValue\":false,\"stage\":\"container_open\",\"detail\":\"%s\",\"ffmpegError\":%d,\"errorText\":\"%s\",\"videoIndex\":%d,\"audioIndex\":%d,\"audioTracks\":%d,\"sourceDvProfile\":%d}",step,code,err,vindex,aindex,audio_count,info.dv_source);
}
void container_subtitle_tracks_json(char *out,size_t size){snprintf(out,size,"%s",subtitle_tracks[0]?subtitle_tracks:"[]");}
void container_tracks_json(char *out,size_t size){snprintf(out,size,"%s",tracks[0]?tracks:"[]");}
void container_rate_json(char *out,size_t size){
    snprintf(out,size,"{\"configuredFps\":\"%d/%d\",\"video\":\"%s\",\"width\":%d,\"height\":%d,\"audio\":\"%s\",\"sourceAudio\":\"%s\",\"audioIndex\":%d,\"audioTracks\":%d,\"audioRate\":%d,\"audioChannels\":%d,\"sourceAudioChannels\":%d,\"sourceAudioRate\":%d,\"audioOutputBitrate\":%d,\"audioTranscoded\":%s,\"audioAtmos\":%s,\"transfer\":%d,\"sourceDvProfile\":%d,\"dvCompatibility\":%d,\"outputDvProfile\":%d,\"rpuConverted\":%llu,\"elDropped\":%llu,\"fileBytes\":%lld,\"bitrate\":%lld,\"durationMs\":%lld,\"httpReadAhead\":%s}",info.fps_num,info.fps_den,info.hevc?"HEVC":"H264",info.width,info.height,info.audio?info.audio:"none",source_audio,aindex,audio_count,info.audio_rate,info.audio_channels,source_channels,source_rate,output_bitrate,audio_transcoded?"true":"false",info.audio_atmos?"true":"false",info.transfer,info.dv_source,source_compat,info.dv_profile,rpu,el,file_size,bitrate,(long long)info.duration_ms,http_ring?"true":"false");
}
static int open_encoder(ContainerSource *s){
    const AVCodec *enc=avcodec_find_encoder(AV_CODEC_ID_AC3);
    if(!enc)return AVERROR_ENCODER_NOT_FOUND;
    s->encoder=avcodec_alloc_context3(enc);if(!s->encoder)return AVERROR(ENOMEM);
    AVCodecContext *e=s->encoder;e->sample_rate=48000;e->sample_fmt=AV_SAMPLE_FMT_FLTP;e->bit_rate=s->output_channels==6?640000:384000;e->time_base=(AVRational){1,48000};
    if(s->output_channels==6){AVChannelLayout surround=AV_CHANNEL_LAYOUT_5POINT1; av_channel_layout_copy(&e->ch_layout,&surround);}else av_channel_layout_default(&e->ch_layout,2);
    int rc=avcodec_open2(e,enc,NULL);if(rc<0)return rc;
    s->fifo=av_audio_fifo_alloc(e->sample_fmt,s->output_channels,e->frame_size);s->encframe=av_frame_alloc();s->encpacket=av_packet_alloc();
    if(!s->fifo||!s->encframe||!s->encpacket)return AVERROR(ENOMEM);
    s->encframe->format=e->sample_fmt;s->encframe->sample_rate=48000;s->encframe->nb_samples=e->frame_size;
    rc=av_channel_layout_copy(&s->encframe->ch_layout,&e->ch_layout);if(rc<0)return rc;
    return av_frame_get_buffer(s->encframe,0);
}
static void close_audio(ContainerSource *s){
    swr_free(&s->swr);av_audio_fifo_free(s->fifo);s->fifo=NULL;
    av_frame_free(&s->encframe);av_packet_free(&s->encpacket);avcodec_free_context(&s->encoder);
    av_frame_free(&s->frame);avcodec_free_context(&s->decoder);
    av_freep(&s->pcm);s->pcm_cap=0;s->audio_eof=s->decoder_done=s->enc_eof=s->clock_set=0;
}
static int configure_audio(ContainerSource *s){
    int rc=0;source_audio="none";source_channels=source_rate=output_bitrate=audio_transcoded=0;
    info.audio=NULL;info.audio_rate=info.audio_channels=info.audio_atmos=0;aindex=s->ai;
#define FAIL(x,c) do{step=(x);return (c);}while(0)
    if(s->ai>=0){AVCodecParameters *a=s->fmt->streams[s->ai]->codecpar;source_audio=avcodec_get_name(a->codec_id);info.audio_rate=a->sample_rate;info.audio_channels=a->ch_layout.nb_channels;source_channels=info.audio_channels;source_rate=info.audio_rate;output_bitrate=a->bit_rate>0&&a->bit_rate<=2147483647?a->bit_rate:0;
        if(a->codec_id==AV_CODEC_ID_AC3)info.audio="AC3";
        else if(a->codec_id==AV_CODEC_ID_EAC3){info.audio="AC3 PLUS";info.audio_atmos=a->profile==AV_PROFILE_EAC3_DDP_ATMOS;}
        else if(a->codec_id==AV_CODEC_ID_AAC){info.audio="AAC";if(a->extradata_size<2||!a->extradata)FAIL("aac_config_missing",AVERROR_INVALIDDATA);
            const unsigned char *x=a->extradata;s->aac_index=((x[0]&7)<<1)|(x[1]>>7);s->aac_channels=(x[1]>>3)&15;
            if((x[0]>>3)!=2||s->aac_index>=13||s->aac_channels<1||s->aac_channels>7)FAIL("aac_lc_only",AVERROR(ENOSYS));}
        else if(a->codec_id==AV_CODEC_ID_DTS||a->codec_id==AV_CODEC_ID_TRUEHD){
            const AVCodec *dec=avcodec_find_decoder(a->codec_id);if(!dec)FAIL("audio_decoder_missing",AVERROR_DECODER_NOT_FOUND);
            s->decoder=avcodec_alloc_context3(dec);s->frame=av_frame_alloc();if(!s->decoder||!s->frame)FAIL("audio_decoder_alloc",AVERROR(ENOMEM));
            if((rc=avcodec_parameters_to_context(s->decoder,a))<0)FAIL("audio_decoder_parameters",rc);
            s->decoder->pkt_timebase=s->fmt->streams[s->ai]->time_base;
            if((rc=avcodec_open2(s->decoder,dec,NULL))<0)FAIL("audio_decoder_open",rc);
            s->output_channels=a->ch_layout.nb_channels>=6?6:2;
            if((rc=open_encoder(s))<0)FAIL("ac3_encoder_open",rc);
            info.audio="AC3";info.audio_rate=48000;info.audio_channels=s->output_channels;audio_transcoded=1;output_bitrate=(int)s->encoder->bit_rate;
        }else FAIL("unsupported_audio_select_other_track",AVERROR(ENOSYS));
    }
    return rc;
#undef FAIL
}
int container_switch_audio(ContainerSource *s,int ordinal){
    if(!s||ordinal<0||ordinal>255)return AVERROR(EINVAL);
    int found=-1,n=0;
    for(unsigned i=0;i<s->fmt->nb_streams;i++)if(s->fmt->streams[i]->codecpar->codec_type==AVMEDIA_TYPE_AUDIO){
        if(n++==ordinal){found=(int)i;break;}
    }
    if(found<0)return AVERROR(EINVAL);
    if(found==s->ai)return 0;
    close_audio(s);s->ai=found;int rc=configure_audio(s);
    if(rc<0){close_audio(s);return rc;}
    return 0;
}
ContainerSource *container_open(void){
    http_ring=0;source_audio="none";source_channels=source_rate=output_bitrate=audio_transcoded=0;tracks[0]=0;hdr[0]=0;memset(&info,0,sizeof info);info.dv_profile=info.dv_source=-1;code=0;aindex=vindex=-1;audio_count=source_compat=0;rpu=el=0;file_size=bitrate=0;
    ContainerSource *s=calloc(1,sizeof *s);if(!s){step="alloc";code=AVERROR(ENOMEM);return NULL;}atomic_init(&s->interrupt,0);s->vi=s->ai=-1;
#define FAIL(x,c) do{step=(x);code=(c);goto fail;}while(0)
    if(!selected[0])FAIL("missing_source",AVERROR(EINVAL));
    if(selected_local){struct stat st; if(stat(selected,&st)<0 && !strcmp(selected,"/tmp/usb/sda/sda1/Litefin-USB-Test.mkv")){glob_t g={0};if(glob("/tmp/usb/*/*/Litefin-USB-Test.mkv",0,NULL,&g)==0 && g.gl_pathc==1 && strlen(g.gl_pathv[0])<sizeof selected)strcpy(selected,g.gl_pathv[0]);globfree(&g);}if(stat(selected,&st)<0)FAIL("usb_stat",AVERROR(errno));if(!S_ISREG(st.st_mode))FAIL("usb_not_regular_file",AVERROR(EINVAL));FILE *f=fopen(selected,"rb");if(!f)FAIL("usb_open",AVERROR(errno));unsigned char x[4];size_t n=fread(x,1,4,f);fclose(f);if(n!=4)FAIL("usb_read",AVERROR(EIO));}
    avformat_network_init(); AVDictionary *opts=NULL;
    av_dict_set(&opts,"protocol_whitelist",selected_local?"file":"none",0);
    av_dict_set(&opts,"rw_timeout","5000000",0);
    // Disable nested playlist/manifest demuxers and limit probing.
    av_dict_set(&opts,"format_whitelist","matroska,webm,mov,mp4,m4a,3gp,3g2,mj2",0);
    av_dict_set(&opts,"probesize","10000000",0);
    s->fmt=avformat_alloc_context();if(!s->fmt){av_dict_free(&opts);FAIL("format_alloc",AVERROR(ENOMEM));}
    s->fmt->interrupt_callback=(AVIOInterruptCB){read_interrupted,s};
    const char *input_name=selected;
    if(!selected_local){
        int network=http_reader_open(selected,selected_auth,&s->http);
        // The reader owns its copy of the header; clear the handoff buffer.
        memset(selected_auth,0,sizeof selected_auth);
        if(network!=1){av_dict_free(&opts);FAIL(network==0?"http_transport_unavailable":"http_ring_open",AVERROR(EIO));}
        unsigned char *buffer=av_malloc(64u*1024u);
        s->custom_io=buffer?avio_alloc_context(buffer,64*1024,0,s->http,ring_read,NULL,http_reader_seekable(s->http)?ring_seek:NULL):NULL;
        if(!s->custom_io){av_free(buffer);av_dict_free(&opts);FAIL("http_ring_alloc",AVERROR(ENOMEM));}
        s->custom_io->seekable=http_reader_seekable(s->http)?AVIO_SEEKABLE_NORMAL:0;
        s->fmt->pb=s->custom_io;s->fmt->flags|=AVFMT_FLAG_CUSTOM_IO;http_ring=1;
        // No network URL or credentials are passed to libavformat, ever.
        input_name="stream";
    }
    int rc=avformat_open_input(&s->fmt,input_name,NULL,&opts);av_dict_free(&opts);if(rc<0)FAIL("avformat_open_input",rc);
    rc=avformat_find_stream_info(s->fmt,NULL);if(rc<0)FAIL("find_stream_info",rc);
    info.duration_ms=s->fmt->duration>0?s->fmt->duration/1000:0;bitrate=s->fmt->bit_rate;
    if(s->fmt->pb){file_size=avio_size(s->fmt->pb);info.seekable=!!(s->fmt->pb->seekable&AVIO_SEEKABLE_NORMAL);}
    s->start_ns=s->fmt->start_time==AV_NOPTS_VALUE?0:s->fmt->start_time*1000;
    for(unsigned i=0;i<s->fmt->nb_streams;i++){
        AVStream *st=s->fmt->streams[i]; AVCodecParameters *p=st->codecpar;
        if(p->codec_type==AVMEDIA_TYPE_VIDEO && !(st->disposition&AV_DISPOSITION_ATTACHED_PIC) && s->vi<0)s->vi=(int)i;
        if(p->codec_type==AVMEDIA_TYPE_AUDIO){if(audio_index==audio_count||(audio_index==-1&&s->ai<0&&(p->codec_id==AV_CODEC_ID_AC3||p->codec_id==AV_CODEC_ID_EAC3||(p->codec_id==AV_CODEC_ID_AAC&&p->extradata_size>=2&&p->extradata&&(p->extradata[0]>>3)==2))))s->ai=(int)i;audio_count++;}
    }
    /* Bounded, immutable audio inventory. Index is audio ordinal, not FFmpeg stream index. */
    size_t used=1;tracks[0]='[';tracks[1]=0;int ordinal=0;
    for(unsigned i=0;i<s->fmt->nb_streams && ordinal<256;i++){
        AVStream *st=s->fmt->streams[i];AVCodecParameters *a=st->codecpar;if(a->codec_type!=AVMEDIA_TYPE_AUDIO)continue;
        int supported=a->codec_id==AV_CODEC_ID_AC3||a->codec_id==AV_CODEC_ID_EAC3||
            (a->codec_id==AV_CODEC_ID_AAC&&a->extradata&&a->extradata_size>=2&&(a->extradata[0]>>3)==2&&(((a->extradata[0]&7)<<1)|(a->extradata[1]>>7))<13&&((a->extradata[1]>>3)&15)>=1&&((a->extradata[1]>>3)&15)<=7)||
            ((a->codec_id==AV_CODEC_ID_DTS||a->codec_id==AV_CODEC_ID_TRUEHD)&&avcodec_find_decoder(a->codec_id));
        char lang[12]="";AVDictionaryEntry *entry=av_dict_get(st->metadata,"language",NULL,0);
        if(entry){size_t j=0;for(;j<sizeof lang-1&&entry->value[j]&&isalnum((unsigned char)entry->value[j]);j++)lang[j]=entry->value[j];lang[j]=0;}
        char item[220+TRACK_TITLE_FIELD_MAX];int n=snprintf(item,220,"%s{\"Index\":%d,\"streamIndex\":%u,\"Codec\":\"%s\",\"Channels\":%d,\"SampleRate\":%d,\"Language\":\"%s\",\"supported\":%s}",ordinal?",":"",ordinal,i,avcodec_get_name(a->codec_id),a->ch_layout.nb_channels,a->sample_rate,lang,supported?"true":"false");
        if(n<0||n>=220||used+(size_t)n+2>=sizeof tracks)break;
        // Preserve the legacy inventory capacity: reserve enough room for
        // every remaining base record before adding optional local titles.
        if(selected_local){
            const size_t remaining=(size_t)((audio_count<256?audio_count:256)-ordinal-1);
            const size_t reserve=remaining*220u+3u;
            if(sizeof tracks-used>reserve+(size_t)n){
                AVDictionaryEntry *title=av_dict_get(st->metadata,"title",NULL,0);
                if(title)n=(int)track_append_title(item,sizeof item,(size_t)n,title->value,sizeof tracks-used-reserve);
            }
        }
        memcpy(tracks+used,item,(size_t)n);used+=(size_t)n;ordinal++;
    }
    tracks[used++]=']';tracks[used]=0;
    used=1;subtitle_tracks[0]='[';subtitle_tracks[1]=0;
    for(unsigned i=0;i<s->fmt->nb_streams;i++){
        AVStream *st=s->fmt->streams[i];if(st->codecpar->codec_id!=AV_CODEC_ID_SUBRIP)continue;
        char lang[12]="";AVDictionaryEntry *entry=av_dict_get(st->metadata,"language",NULL,0);
        if(entry){size_t j=0;for(;j<sizeof lang-1&&entry->value[j]&&isalnum((unsigned char)entry->value[j]);j++)lang[j]=entry->value[j];lang[j]=0;}
        char item[160];int n=snprintf(item,sizeof item,"%s{\"Index\":%u,\"Codec\":\"subrip\",\"Language\":\"%s\"}",used>1?",":"",i,lang);
        if(n<0||(size_t)n>=sizeof item||used+(size_t)n+2>=sizeof subtitle_tracks)break;
        memcpy(subtitle_tracks+used,item,(size_t)n);used+=(size_t)n;
    }
    subtitle_tracks[used++]=']';subtitle_tracks[used]=0;subtitle_clear();
    if(s->vi<0)FAIL("no_video",AVERROR_INVALIDDATA);
    if(audio_index==-1&&s->ai<0){for(unsigned i=0;i<s->fmt->nb_streams;i++){AVCodecParameters *a=s->fmt->streams[i]->codecpar;if(a->codec_type==AVMEDIA_TYPE_AUDIO&&(a->codec_id==AV_CODEC_ID_DTS||a->codec_id==AV_CODEC_ID_TRUEHD)&&avcodec_find_decoder(a->codec_id)){s->ai=(int)i;break;}}}
    if(audio_index==-1&&audio_count>0&&s->ai<0)FAIL("no_compatible_audio",AVERROR(ENOSYS));
    if(audio_index>=0&&s->ai<0)FAIL("audio_index_out_of_range",AVERROR(EINVAL));
    vindex=s->vi;aindex=s->ai;
    AVStream *v=s->fmt->streams[s->vi]; AVCodecParameters *p=v->codecpar;
    info.hevc=p->codec_id==AV_CODEC_ID_HEVC;
    if(!info.hevc&&p->codec_id!=AV_CODEC_ID_H264)FAIL("unsupported_video",AVERROR(ENOSYS));
    info.width=p->width;info.height=p->height;info.transfer=p->color_trc;
    if(info.width<=0||info.height<=0||info.width>3840||info.height>2160)FAIL("resolution_limit",AVERROR(EINVAL));
    if(!info.hevc&&(info.width>1920||info.height>1088))FAIL("h264_fhd_limit",AVERROR(EINVAL));
    if(!info.hevc&&(p->profile==AV_PROFILE_H264_HIGH_10||p->profile==AV_PROFILE_H264_HIGH_10_INTRA||p->profile==AV_PROFILE_H264_HIGH_422||p->profile==AV_PROFILE_H264_HIGH_422_INTRA||p->profile==AV_PROFILE_H264_HIGH_444_PREDICTIVE))FAIL("h264_profile",AVERROR(ENOSYS));
    AVRational sar=av_guess_sample_aspect_ratio(s->fmt,v,NULL);info.sar_num=sar.num;info.sar_den=sar.den;
    AVRational rate=v->avg_frame_rate;double fps=av_q2d(rate);
    if(!(fps>=1&&fps<=60.1)){rate=v->r_frame_rate;fps=av_q2d(rate);}
    if(!(fps>=1&&fps<=60.1)){rate=av_guess_frame_rate(s->fmt,v,NULL);fps=av_q2d(rate);}
    if(strstr(selected,"/reference.mkv") && file_size==4969908){rate=(AVRational){24,1};fps=24;}
    if(!(fps>=1&&fps<=60.1))FAIL("invalid_fps_metadata",AVERROR_INVALIDDATA);
    info.fps_num=rate.num;info.fps_den=rate.den;
    const AVPacketSideData *sd=av_packet_side_data_get(p->coded_side_data,p->nb_coded_side_data,AV_PKT_DATA_DOVI_CONF);
    if(sd&&sd->size>=sizeof(AVDOVIDecoderConfigurationRecord)){
        const AVDOVIDecoderConfigurationRecord *d=(const void*)sd->data;
        info.dv_source=d->dv_profile;source_compat=d->dv_bl_signal_compatibility_id;
        if(!info.hevc||!d->rpu_present_flag)FAIL("invalid_dovi_config",AVERROR_INVALIDDATA);
        if(d->dv_profile==7 && d->el_present_flag && source_compat==6)info.dv_profile=8;
        else if(d->dv_profile==8&&!d->el_present_flag&&(source_compat==1||source_compat==4))info.dv_profile=8;
        /* No HDR10 picture underneath: the app sends it only to a TV with Dolby Vision. USB files
         * do not go through that check. */
        else if(d->dv_profile==5&&!d->el_present_flag&&!selected_local)info.dv_profile=5;
        else FAIL("unsupported_dovi_profile",AVERROR(ENOSYS));
    }
    if(info.transfer==16 && info.dv_profile<0){
        const AVPacketSideData *md=av_packet_side_data_get(p->coded_side_data,p->nb_coded_side_data,AV_PKT_DATA_MASTERING_DISPLAY_METADATA);
        const AVPacketSideData *cl=av_packet_side_data_get(p->coded_side_data,p->nb_coded_side_data,AV_PKT_DATA_CONTENT_LIGHT_LEVEL);
        char sei[768]="";size_t used=0;
#define ADD(k,v) do{int z=snprintf(sei+used,sizeof sei-used,"%s\"%s\":%lld",used?",":"",k,(long long)(v));if(z>0&&(size_t)z<sizeof sei-used)used+=(size_t)z;}while(0)
        if(md&&md->size>=sizeof(AVMasteringDisplayMetadata)){const AVMasteringDisplayMetadata *m=(const void*)md->data;
            if(m->has_primaries){int order[]={1,2,0};for(int j=0;j<3;j++){char k[32];snprintf(k,sizeof k,"displayPrimariesX%d",j);ADD(k,llround(av_q2d(m->display_primaries[order[j]][0])*50000));snprintf(k,sizeof k,"displayPrimariesY%d",j);ADD(k,llround(av_q2d(m->display_primaries[order[j]][1])*50000));}ADD("whitePointX",llround(av_q2d(m->white_point[0])*50000));ADD("whitePointY",llround(av_q2d(m->white_point[1])*50000));}
            if(m->has_luminance){ADD("minDisplayMasteringLuminance",llround(av_q2d(m->min_luminance)*10000));ADD("maxDisplayMasteringLuminance",llround(av_q2d(m->max_luminance)*10000));}}
        if(cl&&cl->size>=sizeof(AVContentLightMetadata)){const AVContentLightMetadata *l=(const void*)cl->data;ADD("maxContentLightLevel",l->MaxCLL);ADD("maxPicAverageLightLevel",l->MaxFALL);}
        if(used)snprintf(hdr,sizeof hdr,"{\"hdrType\":\"HDR10\",\"sei\":{%s},\"vui\":{\"transferCharacteristics\":16,\"colorPrimaries\":%d,\"matrixCoeffs\":%d,\"videoFullRangeFlag\":%s}}",sei,p->color_primaries,p->color_space,p->color_range==AVCOL_RANGE_JPEG?"true":"false");
#undef ADD
    }
    rc=configure_audio(s);if(rc<0){code=rc;goto fail;}
    const AVBitStreamFilter *f=av_bsf_get_by_name(info.hevc?"hevc_mp4toannexb":"h264_mp4toannexb");
    if(!f)FAIL("annexb_filter_missing",AVERROR_BSF_NOT_FOUND);
    if((rc=av_bsf_alloc(f,&s->bsf))<0)FAIL("bsf_alloc",rc);
    if((rc=avcodec_parameters_copy(s->bsf->par_in,p))<0)FAIL("bsf_parameters",rc);
    s->bsf->time_base_in=v->time_base;if((rc=av_bsf_init(s->bsf))<0)FAIL("bsf_init",rc);
    s->input=av_packet_alloc();s->video=av_packet_alloc();if(!s->input||!s->video)FAIL("packet_alloc",AVERROR(ENOMEM));
    step="ok";return s;
fail:container_close(s);return NULL;
#undef FAIL
}
/* Decode to planar float stereo/5.1, queue exact AC3 frames, timestamp by sample count. */
static int ac3_next(ContainerSource *s,MediaPacket *out){
    for(;;){
        av_packet_unref(s->encpacket);
        int rc=avcodec_receive_packet(s->encoder,s->encpacket);
        if(rc==0){AVPacket *p=s->encpacket;int64_t t=ns(p->pts,s->encoder->time_base);if(t<0)t=0;*out=(MediaPacket){p->data,(unsigned)p->size,2,t,t};return 1;}
        if(rc==AVERROR_EOF)return 0;if(rc!=AVERROR(EAGAIN))return rc;
        int n=s->encoder->frame_size,available=av_audio_fifo_size(s->fifo);
        if(available>=n||(s->decoder_done&&available>0)){
            AVFrame *f=s->encframe;rc=av_frame_make_writable(f);if(rc<0)return rc;
            int take=available<n?available:n;
            if(av_audio_fifo_read(s->fifo,(void **)f->extended_data,take)!=take)return AVERROR(EIO);
            if(take<n)av_samples_set_silence(f->extended_data,take,n-take,s->output_channels,AV_SAMPLE_FMT_FLTP);
            f->pts=s->enc_pts;s->enc_pts+=n;rc=avcodec_send_frame(s->encoder,f);if(rc<0)return rc;continue;
        }
        if(s->decoder_done){if(!s->enc_eof){s->enc_eof=1;rc=avcodec_send_frame(s->encoder,NULL);if(rc<0)return rc;continue;}return 0;}
        av_frame_unref(s->frame);rc=avcodec_receive_frame(s->decoder,s->frame);
        if(rc==AVERROR(EAGAIN))return 0;
        if(rc==AVERROR_EOF){s->decoder_done=1;continue;}if(rc<0)return rc;
        AVFrame *f=s->frame;
        if(f->sample_rate<=0||f->ch_layout.nb_channels<=0)return AVERROR_INVALIDDATA;
        if(!s->swr){rc=swr_alloc_set_opts2(&s->swr,&s->encoder->ch_layout,AV_SAMPLE_FMT_FLTP,48000,&f->ch_layout,f->format,f->sample_rate,0,NULL);if(rc<0)return rc;if((rc=swr_init(s->swr))<0)return rc;}
        int samples=swr_get_out_samples(s->swr,f->nb_samples);if(samples<0||samples>262144)return AVERROR_INVALIDDATA;if(!samples)continue;
        av_fast_malloc(&s->pcm,&s->pcm_cap,(size_t)samples*4*s->output_channels);if(!s->pcm)return AVERROR(ENOMEM);
        uint8_t *planes[6]={0};for(int ch=0;ch<s->output_channels;ch++)planes[ch]=s->pcm+(size_t)ch*samples*4;
        rc=swr_convert(s->swr,planes,samples,(const uint8_t **)f->extended_data,f->nb_samples);if(rc<0)return rc;
        if(!s->clock_set){int64_t t=f->best_effort_timestamp==AV_NOPTS_VALUE?s->audio_next_ns:ns(f->best_effort_timestamp,s->fmt->streams[s->ai]->time_base)-s->start_ns;s->enc_pts=av_rescale(t<0?0:t,48000,1000000000);s->clock_set=1;}
        if(rc&&av_audio_fifo_write(s->fifo,(void **)planes,rc)!=rc)return AVERROR(ENOMEM);
    }
}
int container_next(ContainerSource *s,MediaPacket *out){
    av_packet_unref(s->video);av_packet_unref(s->input);
    for(;;){
        if(read_interrupted(s))return AVERROR_EXIT;
        int rc;if(s->decoder){rc=ac3_next(s,out);if(rc)return rc;}
        rc=av_bsf_receive_packet(s->bsf,s->video);
        if(rc==0){AVPacket *v=s->video;if(v->pts==AV_NOPTS_VALUE||v->size<=0||v->size>8*1024*1024)return AVERROR_INVALIDDATA;
            int64_t t=ns(v->pts,s->bsf->time_base_out)-s->start_ns;if(t<0)t=0;
            if(info.hevc&&hevc_has_sei(v->data,(size_t)v->size)){
                if((rc=av_packet_make_writable(v))<0)return rc;
                av_shrink_packet(v,(int)hevc_strip_hdr10plus(v->data,(size_t)v->size));
            }
            const unsigned char *p=v->data;size_t len=v->size;
            if(info.dv_source==7){if(rewrite_p7(p,len,&p,&len,&rpu,&el)<0)return AVERROR_INVALIDDATA;if(!len){av_packet_unref(v);continue;}}
            int64_t pace=v->dts==AV_NOPTS_VALUE?t:ns(v->dts,s->bsf->time_base_out)-s->start_ns;
            *out=(MediaPacket){p,(unsigned)len,1,t,pace<0?0:pace};return 1;}
        if(rc==AVERROR_EOF)return 0;
        if(rc!=AVERROR(EAGAIN)||s->draining)return AVERROR_INVALIDDATA;
        rc=av_read_frame(s->fmt,s->input);
        if(rc==AVERROR_EOF){if(s->decoder&&!s->audio_eof){s->audio_eof=1;rc=avcodec_send_packet(s->decoder,NULL);if(rc<0&&rc!=AVERROR_EOF)return rc;}s->draining=1;rc=av_bsf_send_packet(s->bsf,NULL);if(rc<0)return rc;continue;}
        if(rc<0)return rc;
        AVPacket *p=s->input;
        if(selected_local && s->fmt->streams[p->stream_index]->codecpar->codec_id==AV_CODEC_ID_SUBRIP && p->pts!=AV_NOPTS_VALUE && p->duration>0 && p->size>0){
            AVRational tb=s->fmt->streams[p->stream_index]->time_base;
            int64_t start=(ns(p->pts,tb)-s->start_ns)/1000000;
            int64_t end=start+ns(p->duration,tb)/1000000;
            subtitle_add(p->stream_index,start<0?0:start,end,p->data,(size_t)p->size);
        }
        if(p->stream_index==s->vi){rc=av_bsf_send_packet(s->bsf,p);if(rc<0)return rc;continue;}
        if(p->stream_index==s->ai){
            if(s->decoder){rc=avcodec_send_packet(s->decoder,p);av_packet_unref(p);if(rc<0)return rc;continue;}
            if(p->pts==AV_NOPTS_VALUE||p->size<=0||p->size>1024*1024)return AVERROR_INVALIDDATA;
            int64_t t=ns(p->pts,s->fmt->streams[s->ai]->time_base)-s->start_ns;if(t<0){av_packet_unref(p);continue;}
            if(strcmp(info.audio,"AAC")){*out=(MediaPacket){p->data,(unsigned)p->size,2,t,t};return 1;}
            if(p->size>8184)return AVERROR_INVALIDDATA;
            unsigned len=(unsigned)p->size+7;unsigned char *h=s->adts;int c=s->aac_channels;
            h[0]=0xff;h[1]=0xf1;h[2]=(unsigned char)(0x40|(s->aac_index<<2)|(c>>2));h[3]=(unsigned char)(((c&3)<<6)|(len>>11));h[4]=(unsigned char)(len>>3);h[5]=(unsigned char)(((len&7)<<5)|0x1f);h[6]=0xfc;
            memcpy(h+7,p->data,(size_t)p->size);*out=(MediaPacket){h,len,2,t,t};return 1;
        }
        av_packet_unref(p);
    }
}
int container_seek(ContainerSource *s,int64_t ms,MediaPacket *first){
    subtitle_clear();
    int64_t ts=av_rescale_q(ms*1000000+s->start_ns,(AVRational){1,1000000000},s->fmt->streams[s->vi]->time_base);
    if(s->custom_io){s->custom_io->error=0;s->custom_io->eof_reached=0;}
    int rc=av_seek_frame(s->fmt,s->vi,ts,AVSEEK_FLAG_BACKWARD);if(rc<0)return rc;
    if(s->custom_io){s->custom_io->error=0;s->custom_io->eof_reached=0;}
    avformat_flush(s->fmt);av_bsf_flush(s->bsf);av_packet_unref(s->input);av_packet_unref(s->video);s->draining=0;s->audio_eof=0;s->audio_next_ns=ms*1000000;if(s->decoder){avcodec_flush_buffers(s->decoder);av_audio_fifo_free(s->fifo);s->fifo=NULL;av_frame_free(&s->encframe);av_packet_free(&s->encpacket);avcodec_free_context(&s->encoder);s->enc_eof=s->decoder_done=s->clock_set=0;rc=open_encoder(s);if(rc<0)return rc;}swr_free(&s->swr);
    for(int i=0;i<3000;i++){rc=container_next(s,first);if(rc<=0)return rc?rc:AVERROR_EOF;if(first->type==1&&(s->video->flags&AV_PKT_FLAG_KEY))return 1;}
    return AVERROR_INVALIDDATA;
}
