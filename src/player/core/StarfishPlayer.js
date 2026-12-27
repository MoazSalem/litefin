// SPDX-License-Identifier: MPL-2.0
import { WebOSPlayer } from './WebOSPlayer.js';
import { starfishTrackRequest } from '../../webos/StarfishRouting.js';
import { StarfishSession } from '../../webos/StarfishSession.js';
// Keep every ordinary WebOSPlayer path intact. Only a capability-gated request
// takes the native route, using the existing JellyfinPlayer and HTML OSD.
export class StarfishPlayer extends WebOSPlayer {
    constructor(options){super(options);this.nativeRequest=null;this.nativeActive=false;this.nativeSession=new StarfishSession(e=>this.onEvent(e));}
    configureNative(request){this.nativeRequest=request;}
    getVideoElement(){return this.nativeRequest||this.nativeActive?null:super.getVideoElement();}
    async play(options){
        const request=this.nativeRequest;
        if(this.nativeActive){await this.nativeSession.stop();this.nativeActive=false;}
        if(!request){this.container?.classList.remove('starfish-integrated-active');return super.play(options);}
        await super.stop();
        this.nativeActive=true;this.container?.classList.add('starfish-integrated-active');
        if(this.container)this.container.style.backgroundColor='transparent';
        try{await this.nativeSession.play(request,Number(options.startPositionTicks||0)/10000);if(options.autoPlay===false)await this.nativeSession.command('pause');}
        catch(e){this.nativeActive=!!this.nativeSession.active;if(!this.nativeActive)this.container?.classList.remove('starfish-integrated-active');throw e;}
    }
    async stop(){try{if(this.nativeActive||this.nativeSession.active)await this.nativeSession.stop();}finally{this.nativeActive=!!this.nativeSession.active;this.nativeRequest=null;if(!this.nativeActive)this.container?.classList.remove('starfish-integrated-active');}await super.stop();}
    pause(){if(this.nativeActive)return this.nativeSession.command('pause');return super.pause();}
    unpause(){if(this.nativeActive)return this.nativeSession.command('resume');return super.unpause();}
    seek(ticks,options){if(this.nativeActive)return this.nativeSession.seek(ticks);return super.seek(ticks,options);}
    getCurrentTime(){return this.nativeActive?this.nativeSession.position:super.getCurrentTime();}
    getDuration(){return this.nativeActive?this.nativeSession.duration:super.getDuration();}
    isPaused(){return this.nativeActive?this.nativeSession.paused:super.isPaused();}
    isBuffering(){return this.nativeActive?this.nativeSession.buffering:false;}
    async switchNativeAudio(source,index){
        if(!this.nativeActive)return false;
        const next=starfishTrackRequest(this.nativeRequest,source,index);
        if(!next)return false;
        if(next.audio===this.nativeRequest.audio)return true;
        const ok=await this.nativeSession.switchAudio(next);
        if(ok)this.nativeRequest=next;
        return ok;
    }
    supportsNativeAudioTracks(){return this.nativeRequest||this.nativeActive?false:super.supportsNativeAudioTracks();}
    setSubtitleStreamIndex(index){if(!this.nativeActive&&!this.nativeRequest)return super.setSubtitleStreamIndex(index);}
    setSubtitleOffset(seconds){if(!this.nativeActive&&!this.nativeRequest)return super.setSubtitleOffset(seconds);}
    setSpeed(speed){if(!this.nativeActive)return super.setSpeed(speed);}
    setAspectRatio(mode){if(!this.nativeActive)return super.setAspectRatio(mode);}
    setVolume(value){if(!this.nativeActive)return super.setVolume(value);}
    setMuted(value){if(!this.nativeActive)return super.setMuted(value);}
    toggleMute(){if(!this.nativeActive)return super.toggleMute();}
    destroy(){if(this.nativeActive||this.nativeSession.active){this.stop().then(()=>super.destroy()).catch(()=>{});}else super.destroy();}
}
