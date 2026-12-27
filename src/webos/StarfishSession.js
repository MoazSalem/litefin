// SPDX-License-Identifier: MPL-2.0
const BASE='luna://org.litefin.starfish.starfish/';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function bounded(promise, ms) {
    let timer;
    return Promise.race([promise, new Promise(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]).finally(()=>clearTimeout(timer));
}
export function lunaCall(method, payload, timeout=4000, Bridge=window.PalmServiceBridge) {
    return new Promise((resolve,reject)=>{
        let b,t,done=false;
        const finish=(err,value)=>{if(done)return;done=true;clearTimeout(t);try{b?.cancel();}catch(_){} err?reject(err):resolve(value);};
        try{b=new Bridge();b.onservicecallback=raw=>{try{finish(null,JSON.parse(raw));}catch(_){finish(new Error('Invalid Starfish reply'));}};
            t=setTimeout(()=>finish(new Error('Starfish '+method+' timeout')),timeout);b.call(BASE+method,JSON.stringify(payload));}
        catch(_){finish(new Error('Starfish bridge unavailable'));}
    });
}
export class StarfishSession {
    constructor(onEvent, rpc=lunaCall){this.emit=onEvent;this.rpc=rpc;this.active=null;this.position=0;this.duration=0;this.paused=false;this.buffering=false;this.generation=0;this.restarting=false;this.restartPauseIntent=false;this.nativeSeekDisabled=false;this.queuedSeek=null;this.totalRestartSeeks=0;this.totalNativeSeeks=0;}
    async play(request,startMs=0){
        const generation=++this.generation;this.restarting=false;this.nativeSeekDisabled=false;this.queuedSeek=null;this.totalRestartSeeks=0;this.totalNativeSeeks=0;
        const hadActive=!!this.active;await this._stop();
        if(hadActive)await delay(350);
        if(generation!==this.generation)throw new Error('Starfish playback superseded');
        return this._start(request,startMs,false,generation);
    }
    async _start(request,startMs,restart,generation){
        const bytes = new Uint8Array(16);
        globalThis.crypto.getRandomValues(bytes);
        const id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        const s={id,request,stopping:false,done:false,started:false,seekCount:0,pendingSeek:null,poll:null};this.active=s;if(!restart){this.position=0;this.duration=0;}else{this.position=startMs/1000;}this.paused=false;this.buffering=true;
        const payload={url:request.url,audio:request.audio,startMs:Math.max(0,Math.min(2147483647,Math.floor(startMs)||0)),session:id,authToken:request.authToken || ''};
        if(!restart)this.emit({type:'loadstart'});
        s.result=(async()=>{for(let i=0;i<20;i++){if(s.stopping)return {returnValue:false,code:'cancelled'};const r=await this.rpc('loadTest',payload,86440000);if(r.code!=='busy')return r;await delay(200);}return {returnValue:false,code:'busy'};})().catch(()=>({returnValue:false,code:'bridge_failure'}));
        s.result.then(r=>{s.done=true;s.reply=r;clearTimeout(s.poll);if(this.active!==s)return;this.buffering=false;if(!s.started||s.stopping||s.nativeSeeking)return;this.active=null;
            const n=r.nativePlayback||r;if(r.returnValue && n.returnValue && n.endReason==='clip_end')this.emit({type:'ended'});
            else this.emit({type:'error',data:{error:new Error('Starfish playback ended unexpectedly: '+this.diagnostic(s)),type:'playback',starfish:true}});
        });
        const deadline=Date.now()+30000;
        while(this.active===s&&!s.stopping&&!s.done&&generation===this.generation&&Date.now()<deadline){
            const status=await this.rpc('status',{session:id},2000).catch(()=>null);
            if(status?.returnValue){this.update(s,status);if(status.ready && !status.buffering && status.packetsAccepted>0 && (!payload.startMs || status.seekCount>0) && status.frameReady>0){
                if(restart && !(await this._settleRestartPause(s,status,generation)))break;
                if(this.active!==s||s.stopping||generation!==this.generation)break;
                s.started=true;this.buffering=false;
                if(restart){this.restarting=false;this.emit({type:this.paused?'pause':'playing'});this.emit({type:'seeked',data:{time:this.position}});}
                else{this.emit({type:'loadedmetadata',data:{duration:this.duration}});this.emit({type:'canplay'});this.emit({type:'play'});this.emit({type:'playing'});}
                this.poll(s);return;}}
            await delay(200);
        }
        const superseded=this.active!==s||s.stopping||generation!==this.generation;
        if(this.active===s)await this._stop().catch(()=>{});
        const error=new Error(superseded?'Starfish playback superseded':'Starfish could not start: '+this.diagnostic(s));error.superseded=superseded;error.starfish=true;throw error;
    }
    getStatus(){return {...(this.active?.lastStatus||{}),nativeSeekTotal:this.totalNativeSeeks,restartSeekTotal:this.totalRestartSeeks};}
    diagnostic(s){const n=s.reply?.nativePlayback||s.reply||{},v=s.lastStatus||{};const keys=['stage','code','detail','ffmpegError','errorText','endReason','demuxResult','seekResult','seekTargetMs','packetsAccepted','frameReady','errorNumber','controlError','positionMs','readerError','rebuffers','peakQueueBytes'];return JSON.stringify(Object.fromEntries(keys.filter(k=>n[k]!==undefined||v[k]!==undefined).map(k=>[k,n[k]??v[k]])));}
    update(s,v){if(this.active!==s)return;s.lastStatus=v;this.position=Math.max(0,Number(v.positionMs)||0)/1000;this.duration=Math.max(0,Number(v.durationMs)||0)/1000;const oldBuffering=this.buffering;this.buffering=this.restarting||!v.ready||!!v.seekPending||!!v.buffering;
        if(s.started&&!s.nativeSeeking&&!this.restarting&&oldBuffering!==this.buffering&&!v.paused)this.emit({type:this.buffering?'waiting':'playing'});
        const p=!!v.paused;if(s.started&&!s.nativeSeeking&&p!==this.paused)this.emit({type:p?'pause':'playing'});this.paused=p;
        if(Number(v.seekCount)>s.seekCount){s.seekCount=Number(v.seekCount);if(s.started&&!s.nativeSeeking){this.emit({type:'seeked',data:{time:this.position}});if(!this.paused)this.emit({type:'playing'});}}
        if(s.started)this.emit({type:'timeupdate',data:{time:this.position}});
    }
    poll(s){if(this.active!==s||s.done||s.stopping||s.nativeSeeking)return;s.poll=setTimeout(async()=>{const v=await this.rpc('status',{session:s.id},2000).catch(()=>null);if(this.active!==s||s.done||s.stopping||s.nativeSeeking)return;if(v?.returnValue){s.missed=0;this.update(s,v);}else if(++s.missed>=8){this.stop().catch(()=>{});this.emit({type:'error',data:{error:new Error('Starfish status lost'),type:'playback',starfish:true}});return;}this.poll(s);},300);s.missed=s.missed||0;}
    async _sendCommand(s,name,extra={}){if(this.active!==s||s.done||s.stopping)return false;const r=await this.rpc(name,{session:s.id,...extra}).catch(()=>null);if(r?.returnValue&&(name==='pause'||name==='resume'))s.requestedPause=name==='pause';return !!r?.returnValue;}
    async command(name,extra={}){
        // The HTML OSD deliberately pauses on scrub, then resumes immediately
        // after seek(). No native worker may exist at this point. Keep the latest
        // intent until the new worker has reached the target frame.
        if(this.restarting&&(name==='pause'||name==='resume')){this.restartPauseIntent=name==='pause';return true;}
        const s=this.active;if(!s)return false;
        return this._sendCommand(s,name,extra);
    }
    async _settleRestartPause(s,status,generation){
        let applied=Boolean(status.pauseRequested??status.paused);
        const deadline=Date.now()+5000;
        while(this.active===s&&!s.stopping&&!s.done&&generation===this.generation&&Date.now()<deadline){
            const desired=this.restartPauseIntent;
            if(applied!==desired){if(!(await this._sendCommand(s,desired?'pause':'resume')))return false;applied=desired;}
            else if(Boolean(status.paused)===desired){this.paused=desired;s.requestedPause=desired;return true;}
            await delay(100);
            const next=await this.rpc('status',{session:s.id},1000).catch(()=>null);
            if(next?.returnValue){status=next;this.update(s,status);applied=Boolean(status.pauseRequested??status.paused);}
        }
        return false;
    }
    async seek(ticks){
        if(this.restarting){this.queuedSeek=ticks;return true;}
        let ok=await this._seekOnce(ticks);
        while(ok&&this.queuedSeek!==null&&this.active&&!this.restarting){
            const next=this.queuedSeek;this.queuedSeek=null;ok=await this._seekOnce(next);
        }
        return ok;
    }
    async _seekOnce(ticks,audioRequest=null){
        const s=this.active;
        if(!s||!s.started||s.stopping||this.restarting)return false;
        if(audioRequest?!s.lastStatus?.audioSwitchAvailable:(!s.lastStatus?.nativeSeekAvailable||this.nativeSeekDisabled))return this._restart(audioRequest||s.request,ticks,!audioRequest);
        const pos=Math.max(0,Math.min(2147483647,Math.floor(Number(ticks)/10000)||0));
        const generation=++this.generation;
        this.restartPauseIntent=s.requestedPause??this.paused;
        this.restarting=true;this.buffering=true;s.nativeSeeking=true;clearTimeout(s.poll);
        this.emit({type:'waiting'});
        let settled=false;
        try{
            // Feed must run while the new segment is primed; retain OSD's latest
            // play/pause intent, then apply it after the first presented frame.
            if(s.requestedPause||this.paused){
                if(!(await this._sendCommand(s,'resume')))throw new Error('resume before seek rejected');
            }
            const before=s.lastStatus||{};
            const response=audioRequest?await this.rpc('audioTo',{session:s.id,audio:audioRequest.audio},2000):await this.rpc('seekTo',{session:s.id,positionMs:pos},2000);
            if(!response?.returnValue)throw new Error('native seek rejected');
            const deadline=Date.now()+8500;
            while(this.active===s&&!s.stopping&&!s.done&&generation===this.generation&&Date.now()<deadline){
                const v=await this.rpc('status',{session:s.id},1000).catch(()=>null);
                if(v?.returnValue){
                    this.update(s,v);
                    if(v.errorEvent||v.controlError)break;
                    const landed=Number(v.seekAppliedMs);
                    const audioTrackOk=!audioRequest||(Number(v.audioSwitchCount)>Number(before.audioSwitchCount||0));
                    const audioOk=!v.format?.audio||v.format.audio==='none'||Number(v.audioPacketsAccepted)>Math.max(Number(before.audioPacketsAccepted||0),Number(v.seekAudioBase||0));
                    if(Number(v.seekCount)>Number(before.seekCount||0)&&v.seekResult===1&&!v.seekPending&&
                       Number(v.frameReady)>Math.max(Number(before.frameReady||0),Number(v.seekFrameBase||0))&&audioOk&&audioTrackOk&&
                       Number.isFinite(landed)&&Math.abs(Number(v.presentedMs)-landed)<3000){
                        settled=await this._settleRestartPause(s,v,generation);
                        if(settled)break;
                    }
                }
                await delay(100);
            }
        }catch(_){}
        finally{s.nativeSeeking=false;if(generation===this.generation)this.restarting=false;}
        if(generation!==this.generation||this.active!==s||s.stopping)return false;
        if(settled){if(audioRequest)s.request=audioRequest;this.buffering=false;this.totalNativeSeeks+=Math.max(0,Number(s.lastStatus.nativeSeekCount||0)-Number(s.accountedNative||0));s.accountedNative=Number(s.lastStatus.nativeSeekCount||0);this.totalRestartSeeks+=Math.max(0,Number(s.lastStatus.restartSeekCount||0)-Number(s.accountedRestart||0));s.accountedRestart=Number(s.lastStatus.restartSeekCount||0);this.poll(s);this.emit({type:this.paused?'pause':'playing'});this.emit({type:'seeked',data:{time:this.position}});return true;}
        // No positive landing evidence: disable in-place seek for this movie
        // and return to the previously TV-tested decoder restart.
        if(!audioRequest)this.nativeSeekDisabled=true;s.requestedPause=this.restartPauseIntent;
        return this._restart(audioRequest||s.request,ticks,!audioRequest);
    }
    async switchAudio(request){
        if(!request || !this.active || (request.url!==this.active.request.url || request.authToken!==this.active.request.authToken))return false;
        const ok=await this._seekOnce(Math.round(this.position*10000000),request);
        if(ok&&this.queuedSeek!==null&&this.active){const next=this.queuedSeek;this.queuedSeek=null;await this.seek(next);}
        return ok;
    }
    async _restart(request,ticks,isSeek=false){
        const s=this.active;if(!request||!s||!s.started||s.stopping||this.restarting)return false;
        const pos=Math.max(0,Math.min(2147483647,Math.floor(Number(ticks)/10000)||0));
        const generation=++this.generation;this.restartPauseIntent=s.requestedPause??this.paused;this.restarting=true;this.buffering=true;this.emit({type:'waiting'});
        try{await this._stop();if(generation!==this.generation)return false;
            this.buffering=true;await delay(350);if(generation!==this.generation)return false;
            await this._start(request,pos,true,generation);if(isSeek)this.totalRestartSeeks++;return true;
        }catch(error){if(generation===this.generation){this.buffering=false;console.warn('Phase4 restart: '+error.message);this.emit({type:'error',data:{error,type:'playback',starfish:true}});}return false;}
        finally{if(generation===this.generation)this.restarting=false;}
    }
    async stop(){++this.generation;this.restarting=false;this.queuedSeek=null;return this._stop();}
    async _stop(){const s=this.active;if(!s)return;if(s.stopPromise)return s.stopPromise;s.stopping=true;clearTimeout(s.poll);
        s.stopPromise=(async()=>{if(!s.done){await this.rpc('stop',{session:s.id},2500).catch(()=>null);const done=await bounded(s.result.then(()=>true),25000);if(!done)throw new Error('Starfish worker did not stop');}if(this.active===s){this.active=null;this.buffering=false;this.paused=false;}})();
        try{return await s.stopPromise;}finally{s.stopPromise=null;}
    }
}
