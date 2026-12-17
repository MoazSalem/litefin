// SPDX-License-Identifier: MPL-2.0
// USB capability and playback test. No Jellyfin calls; no external companion.
import { lunaCall, StarfishSession } from './StarfishSession.js';
import { UsbOsdPlayer } from './UsbOsdPlayer.js';
import { UsbResumeStore, formatUsbPosition } from './UsbResumeStore.js';
let current = null;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
export function storageDevices(Bridge=window.PalmServiceBridge) {
    return new Promise(resolve => {
        let b,t,done=false;
        const finish=v=>{if(done)return;done=true;clearTimeout(t);try{b.cancel();}catch(_){}resolve(v);};
        try{b=new Bridge();b.onservicecallback=raw=>{try{finish(JSON.parse(raw));}catch(_){finish(null);}};
            t=setTimeout(()=>finish(null),3500);b.call('luna://com.webos.service.attachedstoragemanager/listDevices','{}');}
        catch(_){finish(null);}
    });
}
export function usbRequest(entry,audio=-1){
    if(!entry||entry.directory||typeof entry.token!=='string'||! /^(?:[0-9a-f]{2}){1,1000}$/.test(entry.token)||!Number.isInteger(audio)||audio< -2||audio>255)throw new Error('Invalid USB file or audio track');
    return {url:'usb:'+entry.token,audio};
}
export async function openUsbPlayback(){
    if(current)return;
    await import('../styles/usb-playback.css');
    const { i18n } = await import('../utils/i18n.js');
    const { getLibraryIcon, osdIcons } = await import('../utils/Icons.js');
    if(current)return;
    const previous=document.activeElement;
    const root=document.createElement('section');root.className='phase4-usb';root.setAttribute('role','dialog');root.setAttribute('aria-label','USB Starfish');
    document.body.appendChild(root);current=root;
    let osd=null,adapter=null,playerPage=null,priorActive=null;
    let playbackGeneration=0,stopping=false,playingFile=null;
    let resumeReady=false,lastSavedAt=0,resumeChoice=false;
    let localStorage;try{localStorage=window.localStorage;}catch(_){}
    const bookmarks=new UsbResumeStore(localStorage);
    let closed=false,playing=false,working=false,token='',history=[],generation=0,audio=-1,deviceStatus='',browseNote='';
    const node=(tag,txt,cls)=>{const n=document.createElement(tag);if(txt)n.textContent=txt;if(cls)n.className=cls;return n;};
    const panel=node('div','','phase4-usb-panel');
    const title=node('h2','USB — Starfish');
    const note=node('div','','phase4-usb-note');
    const bar=node('div','','phase4-usb-toolbar');
    const list=node('div','','phase4-usb-list');
    panel.append(title,note,bar,list);
    root.appendChild(panel);
    const button=(parent,label,fn)=>{const b=node('button',label,'btn btn-secondary');b.type='button';b.addEventListener('click',()=>{Promise.resolve().then(fn).catch(e=>{note.textContent=e.message;if(playing)showError(e.message);});});parent.appendChild(b);return b;};
    const session=new StarfishSession(e=>{
        if(closed)return;
        adapter?.event(e);
        if(e.type==='loadedmetadata')resumeReady=true;
        if(e.type==='timeupdate')saveResume();
        if(e.type==='seeked'||e.type==='pause')saveResume(true);
        if(e.type==='error')showError(e.data?.error?.message||i18n.t('StarfishUsbError'));
        if(e.type==='ended')onEnded();
    });
    function saveResume(force=false){
        if(!resumeReady||!playingFile||session.restarting||!session.active?.started)return;
        const now=Date.now();
        if(!force&&now-lastSavedAt<10000)return;
        bookmarks.save(playingFile,session.position*1000,session.duration*1000);
        lastSavedAt=now;
    }
    const saveOnHide=()=>{if(document.hidden)saveResume(true);};
    const saveOnPageHide=()=>saveResume(true);
    document.addEventListener('visibilitychange',saveOnHide);
    window.addEventListener('pagehide',saveOnPageHide);
    function showError(message){
        if(!playerPage){note.textContent=message;return;}
        const n=playerPage.querySelector('.usb-osd-error');n.textContent=message;n.hidden=false;osd?.showAndFocusPlayPause();
    }
    function destroyOsd(){
        if(osd){const menus=osd.menus||[];try{osd.destroy();}catch(e){console.warn('USB OSD cleanup',e);}for(const m of menus){try{m.destroy?.();}catch(e){console.warn('USB menu cleanup',e);}}osd=null;}
        adapter?.removeAllListeners();adapter=null;playerPage?.remove();playerPage=null;
        if(priorActive){if(!priorActive.html)document.documentElement.classList.remove('player-active');if(!priorActive.body)document.body.classList.remove('player-active');priorActive=null;}
        document.documentElement.classList.remove('phase4-usb-active');
    }
    async function browse(next=token){
        if(closed||playing||working)return;const g=++generation;token=next;resumeChoice=false;list.textContent=i18n.t('StarfishUsbLoading');note.textContent=i18n.t('StarfishUsbReading');
        const [reply,devices]=await Promise.all([lunaCall('usbBrowse',{token:next},5000).catch(e=>({returnValue:false,code:e.message})),storageDevices()]);
        if(closed||g!==generation)return;
        // The device API indicates hardware presence only, not filesystem access.
        const ds=Array.isArray(devices?.devices)?devices.devices:[];
        const usb=ds.filter(d=>d?.deviceType==='USB_STORAGE'||d?.type==='USB_STORAGE'||String(d?.deviceUri||'').startsWith('/tmp/usb/'));
        deviceStatus=devices?.returnValue?`LG listDevices: USB ${usb.length}`:i18n.t('StarfishUsbDevicesUnavailable');
        browseNote=`${deviceStatus} | Native mounts: ${reply.mountCount??'?'} | Entries: ${reply.count??0}`;
        if(!reply.returnValue)browseNote+=`\n${i18n.t('StarfishUsbBrowseError')}: ${reply.code||'unknown'} (errno ${reply.errno??'?'})`;
        else if(reply.mountCount===0)browseNote+='\n'+i18n.t('StarfishUsbNoMount');
        if(reply.truncated)browseNote+='\n'+i18n.t('StarfishUsbTruncated');
        note.textContent=browseNote;list.textContent='';
        const entries=Array.isArray(reply.entries)?reply.entries:[];
        entries.sort((a,b)=>Number(b.directory)-Number(a.directory)||String(a.name).localeCompare(String(b.name)));
        for(const e of entries){
            const b=button(list,'',async()=>{if(e.directory){history.push(token);await browse(e.token);}else await chooseFile(e);});
            b.classList.add('phase4-usb-entry');
            const icon=node('span','','phase4-usb-icon');
            // Icons are bundled Litefin SVGs, not file-controlled markup.
            icon.innerHTML=e.directory?getLibraryIcon('folder'):osdIcons.play;
            icon.setAttribute('aria-hidden','true');
            b.append(icon,node('span',e.name,'phase4-usb-name'));
        }
        if(!entries.length)list.textContent=i18n.t('StarfishUsbNoFiles');
        (list.querySelector('button')||refresh).focus();
    }
    function back(){if(resumeChoice)return browse();return history.length?browse(history.pop()):close();}
    async function chooseFile(file){
        const resume=bookmarks.get(file);
        if(!resume)return play(file,0);
        resumeChoice=true;list.textContent='';note.textContent=file.name;
        const resumeButton=button(list,i18n.t('ResumeAt',[formatUsbPosition(resume)]),()=>play(file,resume));
        button(list,i18n.t('StarfishUsbStartOver'),()=>play(file,0));
        button(list,i18n.t('ButtonCancel'),()=>browse());
        resumeButton.focus();
    }
    async function play(file,startMs=0){
        if(working||playing||closed)return;working=true;audio=-1;playingFile=file;resumeReady=false;lastSavedAt=Date.now();resumeChoice=false;const playId=++playbackGeneration;
        try{
            // Use the real Litefin OSD, with the same hardware-plane transparency as PlayerPage.
            await import('../styles/player-page.css');
            // PlayerPage normally lazy-loads this stylesheet; USB bypasses that page.
            await import('../styles/player-osd.css');
            const {default:OSDController}=await import('../player/osd/OSDController.js');
            const {default:SubtitleStyles}=await import('../utils/SubtitleStyles.js');
            const {default:FontLoader}=await import('../utils/FontLoader.js');
            const {PlayerSettings}=await import('../utils/PlayerSettings.js');
            if(closed||playId!==playbackGeneration)return;
            playerPage=node('div','','page player-page phase4-usb-player');
            const plane=node('div','','player-container starfish-integrated-active');plane.id='player-container';
            const overlay=node('div','','player-osd');overlay.id='osd-overlay';
            const error=node('div',i18n.t('StarfishUsbOpening'),'usb-osd-error');error.hidden=false;
            const subtitles=node('div','','subtitle-overlay pos-bottom');const subtitleLine=node('span','','subtitle-line');subtitleLine.hidden=true;subtitleLine.style.whiteSpace='pre-line';subtitles.appendChild(subtitleLine);playerPage.append(plane,overlay,subtitles,error);document.body.appendChild(playerPage);
            priorActive={html:document.documentElement.classList.contains('player-active'),body:document.body.classList.contains('player-active')};
            document.documentElement.classList.add('player-active','phase4-usb-active');document.body.classList.add('player-active');
            playing=true;root.classList.add('playing');
            const styleSubtitles=(line,hdr)=>{
                const bottom=SubtitleStyles.isPrimarySubtitleInBottomHalf();
                subtitles.classList.toggle('pos-bottom',bottom);
                subtitles.classList.toggle('pos-top',!bottom);
                playerPage.classList.toggle('osd-dodging-disabled',PlayerSettings.get('subtitleOsdDodging')===false);
                SubtitleStyles.applyStyles(subtitles,SubtitleStyles.getWindowStyles());
                SubtitleStyles.applyStyles(line,SubtitleStyles.getTextStyles(hdr));
                const font=SubtitleStyles.getCurrentFontId();
                if(font)FontLoader.loadFont(font).catch(()=>{});
            };
            adapter=new UsbOsdPlayer(session,plane,subtitleLine,styleSubtitles);
            osd=new OSDController(adapter,{item:{Name:file.name,Type:'Video',MediaType:'Video'},localPlayback:true,playerPage:{el:playerPage}});
            // Component events normally broadcast globally. USB exit must not reach a Jellyfin page.
            osd.emit=(event)=>{if(event==='exit')stop();};
            osd.mount(overlay);playerPage.addEventListener('mousemove',osd._onMouseMove);osd.showAndFocusPlayPause();
            await session.play(usbRequest(file,audio),startMs);if(playId!==playbackGeneration||closed)return;if(!startMs)bookmarks.clear(file);error.hidden=true;osd.showAndFocusPlayPause();
        }catch(e){if(playId===playbackGeneration&&!closed){if(playing)showError(e.message);else{destroyOsd();note.textContent=e.message;}}}
        finally{if(playId===playbackGeneration)working=false;}
    }
    async function onEnded(){
        if(closed||stopping||!playing)return;
        bookmarks.clear(playingFile);resumeReady=false;
        if(adapter?.getRepeatMode()!=='RepeatOne'||!playingFile){await stop();return;}
        const playId=++playbackGeneration;
        working=true;lastSavedAt=Date.now();
        try{
            // The native load has completed. Start the same local file at zero,
            // keeping the OSD and the last successful audio selection.
            await wait(350);
            if(playId!==playbackGeneration||closed)return;
            await session.play(usbRequest(playingFile,adapter.lastAudio),0);
        }catch(e){if(playId===playbackGeneration&&!closed)showError(e.message);}
        finally{if(playId===playbackGeneration)working=false;}
    }
    async function stop(){
        if(stopping)return;saveResume(true);stopping=true;working=true;++playbackGeneration;
        try{await session.stop();await wait(350);playing=false;playingFile=null;resumeReady=false;destroyOsd();root.classList.remove('playing');working=false;await browse();}
        catch(e){showError(e.message);if(osd)osd._isExiting=false;}
        finally{working=false;stopping=false;}
    }
    async function close(){if(closed)return;if(playing){await stop();if(playing)return;}closed=true;++generation;++playbackGeneration;window.removeEventListener('keydown',key,true);window.removeEventListener('pagehide',saveOnPageHide);document.removeEventListener('visibilitychange',saveOnHide);destroyOsd();root.remove();current=null;previous?.focus();}
    const refresh=button(bar,i18n.t('Refresh'),()=>browse());button(bar,i18n.t('ButtonBack'),back);button(bar,i18n.t('ButtonClose'),close);
    function key(e){
        if(closed)return;
        const k=e.key,code=e.keyCode;
        const mapped=({37:'left',38:'up',39:'right',40:'down',13:'enter',461:'back',27:'back',8:'back',415:'play',19:'pause',179:'playPause',32:'playPause',413:'stop',412:'rewind',417:'fastForward'})[code]||({ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down',Enter:'enter',Escape:'back',Backspace:'back'})[k];
        if(!mapped)return;
        e.preventDefault();e.stopImmediatePropagation();
        if(playing){
            if(mapped==='stop'){stop();return;}
            if(mapped==='back'){if(osd)osd.handleBack();else stop();return;}
            if(mapped==='play'||mapped==='pause'||mapped==='playPause'){
                if(osd?.hasPendingSeekConfirmation())osd.confirmPendingSeek(mapped,e);
                else if(mapped==='play')adapter?.unpause();else if(mapped==='pause')adapter?.pause();else adapter?.togglePlay();
                return;
            }
            if(mapped==='rewind'||mapped==='fastForward'){osd?._executeAction(mapped);return;}
            osd?.handleInput(mapped,e);return;
        }
        if(mapped==='back'){back();return;}
        if(['up','down','left','right'].includes(mapped)){const bs=Array.from(root.querySelectorAll('button')).filter(b=>!b.disabled&&b.offsetParent!==null);const i=bs.indexOf(document.activeElement);const next=(i+(mapped==='up'||mapped==='left'?-1:1)+bs.length)%bs.length;if(bs[next]){bs[next].focus({preventScroll:true});bs[next].scrollIntoView({block:'nearest'});}}
        else if(mapped==='enter'&&root.contains(document.activeElement))document.activeElement.click();
    }
    window.addEventListener('keydown',key,true);browse();
}
