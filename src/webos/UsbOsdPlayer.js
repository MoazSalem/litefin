// SPDX-License-Identifier: MPL-2.0
// Local transport adapter for Litefin's original OSDController. No Jellyfin session.
function decodeTrackTitle(hex) {
    if (typeof hex!=='string' || !hex.length || hex.length>384 || hex.length%2 || /[^0-9a-f]/i.test(hex)) return '';
    try {
        return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(hex.match(/../g).map(x=>parseInt(x,16))))
            .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
    } catch (_) { return ''; }
}
export class UsbOsdPlayer {
    constructor(session,container,subtitleElement=null,styleSubtitles=null){this.styleSubtitles=styleSubtitles;this.repeatMode='RepeatNone';this.lastAudio=-1;this.subtitleElement=subtitleElement;this.subtitleIndex=-1;this.session=session;this.container=container;this.backendType='starfish';this.queuesPostSeekPlay=true;this.listeners=new Map();this.localPlayback=true;}
    on(name,fn){if(!this.listeners.has(name))this.listeners.set(name,new Set());this.listeners.get(name).add(fn);return this;}
    off(name,fn){this.listeners.get(name)?.delete(fn);}
    removeListener(name,fn){this.off(name,fn);}
    removeAllListeners(name){if(name)this.listeners.delete(name);else this.listeners.clear();}
    emit(name,data){for(const fn of [...(this.listeners.get(name)||[])])fn(data);}
    event(e){this.emit(e.type,e.data);if(e.type==='timeupdate'||e.type==='seeked')this.renderSubtitles();if(e.type==='waiting'||e.type==='ended'||e.type==='error')this.clearSubtitles();if(e.type==='loadedmetadata'||e.type==='seeked'){if(e.type==='loadedmetadata')this.refreshSubtitles();this.emit('durationchange');this.emit('mediastreamschange',{audioStreamIndex:this.getCurrentAudioStreamIndex()});}}
    getCurrentPositionTicks(){return Math.round(this.session.position*1e7);}
    getDurationTicks(){return Math.round(this.session.duration*1e7);}
    isPaused(){return this.session.paused;}
    isSeeking(){return this.session.restarting;}
    pause(){return this.session.command('pause');}
    unpause(){return this.session.command('resume');}
    play(){return this.unpause();}
    togglePlay(){return this.isPaused()?this.unpause():this.pause();}
    seek(ticks){const target=Math.max(0,Math.min(this.getDurationTicks()||Infinity,Number(ticks)||0));this.emit('seek',{positionTicks:target});return this.session.seek(target);}
    getChapters(){return [];}
    getRepeatMode(){return this.repeatMode;}
    setRepeatMode(mode){
        if(!['RepeatNone','RepeatOne'].includes(mode))return false;
        this.repeatMode=mode;return true;
    }
    refreshSubtitles(){
        if(this.subtitleElement)this.styleSubtitles?.(this.subtitleElement,this.isCurrentMediaHDR()||this.isCurrentMediaDolbyVision());
        this.renderSubtitles();
    }
    getCurrentMediaSource(){return null;}
    getCurrentPlayMethod(){return 'DirectPlay';}
    getStreamType(){return 'Video';}
    getAudioTracks(){
        return (this.getNativeStatus().audioTracks||[]).filter(t=>t.supported).map(t=>{
            const title=decodeTrackTitle(t.titleHex);
            return {...t,DisplayTitle:[title||('#'+(t.Index+1)),String(t.Codec).toUpperCase(),t.Channels+' ch',t.Language].filter(Boolean).join(' · ')};
        });
    }
    getCurrentAudioStreamIndex(){const v=this.getNativeStatus();const f=v.format;return (v.audioTracks||[]).find(t=>t.streamIndex===f?.audioIndex)?.Index??-1;}
    isAudioTrackNativelyPlayable(track){return !!track.supported;}
    async setAudioStreamIndex(index){
        const t=this.getAudioTracks().find(t=>t.Index===Number(index));
        if(!t||!this.session.active)return false;
        if(index===this.getCurrentAudioStreamIndex())return true;
        const ok=await this.session.switchAudio({...this.session.active.request,audio:t.Index});
        if(ok)this.lastAudio=t.Index;
        this.emit('mediastreamschange',{audioStreamIndex:this.getCurrentAudioStreamIndex()});return ok;
    }
    getSubtitleTracks(){return (this.getNativeStatus().subtitleTracks||[]).map(t=>({...t,DisplayTitle:['SRT',t.Language,'#'+t.Index].filter(Boolean).join(' · ')}));}
    getCurrentSubtitleStreamIndex(){return this.subtitleIndex;}
    setSubtitleStreamIndex(index){this.subtitleIndex=this.getSubtitleTracks().some(t=>t.Index===index)?index:-1;this.renderSubtitles();this.emit('mediastreamschange',{subtitleStreamIndex:this.subtitleIndex});}
    clearSubtitles(){if(this.subtitleElement){this.subtitleElement.textContent='';this.subtitleElement.hidden=true;if(this.subtitleElement.style)this.subtitleElement.style.display='none';}}
    renderSubtitles(){
        if(!this.subtitleElement)return;
        if(this.subtitleIndex<0||this.session.restarting){this.clearSubtitles();return;}
        const ms=this.session.position*1000;
        const cues=(this.getNativeStatus().subtitleCues||[]).filter(c=>c.index===this.subtitleIndex&&ms>=c.startMs&&ms<c.endMs);
        const text=cues.map(c=>{
            try{return new TextDecoder('utf-8').decode(Uint8Array.from(c.hex.match(/../g).map(x=>parseInt(x,16))));}catch(_){return '';}
        }).join('\n');
        this.subtitleElement.textContent=text;this.subtitleElement.hidden=!text;if(this.subtitleElement.style)this.subtitleElement.style.display=text?'inline-block':'none';
    }
    getCurrentSecondarySubtitleStreamIndex(){return -1;}
    getSubtitleRendererName(){return this.subtitleIndex>=0?'SRT / HTML text':'—';}
    isCurrentMediaHDR(){return [16,18].includes(this.getNativeStatus().format?.transfer);}
    isCurrentMediaDolbyVision(){return Number(this.getNativeStatus().format?.outputDvProfile)>0;}
    getNativeStatus(){return this.session.getStatus?.()||this.session.active?.lastStatus||{};}
}
