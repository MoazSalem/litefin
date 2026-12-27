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

import { UsbResumeStore, usbResumeKey, formatUsbPosition } from '../src/webos/UsbResumeStore.js';
import {readFileSync} from 'node:fs';
const token=s=>Buffer.from(s,'utf8').toString('hex');
const file={token:token('sda/film.mkv'),relativeToken:token('film.mkv'),bytes:1234,mtime:12345};
function usbStorage(){const data=new Map();return {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};}
test('USB resume persists across service/browser restart and mount letter change',()=>{
    const storage=usbStorage(),s=new UsbResumeStore(storage);
    s.save(file,1234567,5000000);
    const reloaded=new UsbResumeStore(storage);
    assert.equal(reloaded.get({...file,token:token('sdb/film.mkv')}),1234567);
    assert.equal(reloaded.get({...file,bytes:1235}),0);
    assert.equal(reloaded.get({...file,mtime:12346}),0);
    assert.equal(formatUsbPosition(1234567),'00:20:34');
});
test('USB resume clears at completion and when starting over, and ignores invalid identity',()=>{
    const store=new UsbResumeStore(usbStorage());
    store.save(file,20000,60000);assert.equal(store.get(file),20000);
    store.clear(file);assert.equal(store.get(file),0);
    store.save(file,20000,60000);store.save(file,59000,60000);assert.equal(store.get(file),0);
    store.save({...file,relativeToken:undefined},20000,60000);
    assert.equal(usbResumeKey({...file,relativeToken:undefined}),null);
    assert.equal(store.records.length,0);
});
test('USB store tolerates unavailable or corrupt local storage',()=>{
    const store=new UsbResumeStore({getItem:()=>'{bad',setItem:()=>{throw new Error('denied');}});
    assert.doesNotThrow(()=>store.save(file,20000,60000));assert.equal(store.get(file),20000);
});
test('USB cold launch loads original OSD CSS before creating or mounting the controller',()=>{
    const source=readFileSync(new URL('../src/webos/UsbPlayback.js',import.meta.url),'utf8');
    const css=source.indexOf("await import('../styles/player-osd.css')");
    assert.ok(css>=0&&css<source.indexOf('new OSDController')&&css<source.indexOf('osd.mount('));
    assert.match(source,/session\.play\(usbRequest\(file,audio\),startMs\)/);
    assert.match(source,/bookmarks\.clear\(playingFile\);resumeReady=false/);
});

test('USB browsing and refresh use ordinary usbBrowse only; no forced service exit or polling',()=>{
    const source=readFileSync(new URL('../src/webos/UsbPlayback.js',import.meta.url),'utf8');
    assert.match(source,/lunaCall\('usbBrowse',\{token:next\},5000\)/);
    assert.match(source,/i18n\.t\('Refresh'\),\(\)=>browse\(\)/);
    assert.doesNotMatch(source,/usbRefresh|freshUsbBrowse|monitorDevices|usbDeviceSignature/);
});

test('USB audio titles keep Cyrillic metadata, ordinal fallback and invalid-title safety',()=>{
    const {p,session}=localPlayer();
    const hex=s=>Buffer.from(s,'utf8').toString('hex');
    const base={Codec:'ac3',Channels:2,Language:'rus',supported:true};
    session.active={lastStatus:{audioTracks:[
        {...base,Index:0,titleHex:hex('Дубляж (Мосфильм)')},
        {...base,Index:1,titleHex:hex('Многоголосый закадровый')},
        {...base,Index:2},
        {...base,Index:3,titleHex:'ff'},
        {...base,Index:4,titleHex:hex('<img src=x onerror=alert(1)>')},
        {...base,Index:5,titleHex:hex('a\u202eb\n c')},
        {...base,Index:7,titleHex:'00'.repeat(193)},
        {...base,Index:8,supported:false,titleHex:hex('Not supported')}
    ]}};
    const tracks=p.getAudioTracks();
    assert.deepEqual(tracks.map(t=>t.Index),[0,1,2,3,4,5,7]);
    assert.equal(tracks[0].DisplayTitle,'Дубляж (Мосфильм) · AC3 · 2 ch · rus');
    assert.equal(tracks[1].DisplayTitle,'Многоголосый закадровый · AC3 · 2 ch · rus');
    assert.equal(tracks[2].DisplayTitle,'#3 · AC3 · 2 ch · rus');
    assert.equal(tracks[3].DisplayTitle,'#4 · AC3 · 2 ch · rus');
    assert.equal(tracks[4].DisplayTitle,'<img src=x onerror=alert(1)> · AC3 · 2 ch · rus');
    assert.equal(tracks[5].DisplayTitle,'a b  c · AC3 · 2 ch · rus');
    assert.equal(tracks[6].DisplayTitle,'#8 · AC3 · 2 ch · rus');
});
