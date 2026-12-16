import test from 'node:test';
import assert from 'node:assert/strict';
import {usbRequest,storageDevices} from '../src/webos/UsbPlayback.js';
test('local USB request uses hex token and automatic audio', () => {
    const token = Buffer.from('sdb1/a.mkv', 'utf8').toString('hex');
    assert.deepEqual(usbRequest({ token }), { url: 'usb:' + token, audio: -1 });
});
test('directories and malformed path tokens rejected',()=>{for(const entry of [{directory:true,token:'61'},{token:'../x'},{token:''},{token:'a'}])assert.throws(()=>usbRequest(entry));});
test('invalid audio rejected',()=>assert.throws(()=>usbRequest({token:'61'},256)));
test('LG storage API is detection only',async()=>{class Bridge{call(uri,body){assert.equal(uri,'luna://com.webos.service.attachedstoragemanager/listDevices');assert.equal(body,'{}');this.onservicecallback('{"returnValue":true,"devices":[]}');}cancel(){}} assert.deepEqual(await storageDevices(Bridge),{returnValue:true,devices:[]});});

import {UsbOsdPlayer} from '../src/webos/UsbOsdPlayer.js';
function localPlayer(){const calls=[];const session={position:4.25,duration:5775,paused:false,restarting:false,command:async name=>{calls.push(name);return true;},seek:async ticks=>{calls.push(ticks);return true;}};return {p:new UsbOsdPlayer(session,{}),session,calls};}
test('USB original OSD adapter translates seconds into ticks',()=>{const {p}=localPlayer();assert.equal(p.getCurrentPositionTicks(),42500000);assert.equal(p.getDurationTicks(),57750000000);assert.equal(p.backendType,'starfish');});
test('USB OSD adapter pauses, resumes and queues play during seek',async()=>{const {p,session,calls}=localPlayer();await p.togglePlay();session.paused=true;await p.togglePlay();session.restarting=true;assert.equal(p.isSeeking(),true);assert.equal(p.queuesPostSeekPlay,true);await p.unpause();assert.deepEqual(calls,['pause','resume','resume']);});
test('USB original OSD adapter forwards bounded seek and events',async()=>{const {p,calls}=localPlayer();let target,loaded=0;p.on('seek',e=>target=e.positionTicks);p.on('durationchange',()=>loaded++);await p.seek(-20);assert.equal(target,0);await p.seek(1e15);assert.equal(target,p.getDurationTicks());p.event({type:'loadedmetadata'});assert.equal(loaded,1);assert.deepEqual(calls,[0,p.getDurationTicks()]);});
test('USB OSD has no Jellyfin media source or queue metadata',()=>{const {p}=localPlayer();assert.equal(p.getCurrentMediaSource(),null);assert.deepEqual(p.getChapters(),[]);let n=0;const f=()=>n++;p.on('playing',f);p.event({type:'playing'});p.off('playing',f);p.event({type:'playing'});assert.equal(n,1);});

test('USB audio ordinal comes from native inventory; subtitles render as literal text only',async()=>{
    const {session}=localPlayer();const subtitle={textContent:'',hidden:true};
    session.active={request:{url:'usb:61',audio:0},lastStatus:{format:{audioIndex:3,outputDvProfile:8},audioTracks:[{Index:0,streamIndex:3,Codec:'dts',Channels:6,supported:true},{Index:1,streamIndex:5,Codec:'ac3',Channels:2,supported:true}],subtitleTracks:[{Index:4,Codec:'subrip',Language:'rus'}],subtitleCues:[{index:4,startMs:4000,endMs:5000,hex:'3c623e746578743c2f623e'}]}};
    session.switchAudio=async r=>{assert.equal(r.audio,1);session.active.lastStatus.format.audioIndex=5;return true;};
    const p=new UsbOsdPlayer(session,{},subtitle);
    assert.equal(p.getCurrentAudioStreamIndex(),0);assert.equal(p.getAudioTracks().length,2);assert.equal(await p.setAudioStreamIndex(1),true);assert.equal(p.getCurrentAudioStreamIndex(),1);
    p.setSubtitleStreamIndex(4);assert.equal(subtitle.textContent,'<b>text</b>');assert.equal(subtitle.hidden,false);
    session.position=6;p.event({type:'timeupdate'});assert.equal(subtitle.hidden,true);
    session.position=4.5;p.renderSubtitles();p.event({type:'waiting'});assert.equal(subtitle.hidden,true);
    assert.equal(p.isCurrentMediaDolbyVision(),true);
});
