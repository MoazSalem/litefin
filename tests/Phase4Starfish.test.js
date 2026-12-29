import test from 'node:test';
import assert from 'node:assert/strict';
import {integratedRequest, plainHttp, starfishAudioKind, starfishTrackRequest} from '../src/webos/StarfishRouting.js';
import {StarfishSession} from '../src/webos/StarfishSession.js';
const api={serverUrl:'http://10.0.0.2:8096',accessToken:'test+token',buildUrl(path){return this.serverUrl+path;}};
const item={Id:'film',Type:'Movie',MediaSources:[{Id:'src',Protocol:'File',Container:'mkv',Bitrate:94000000,MediaStreams:[{Type:'Video',Codec:'hevc',DvProfile:7,Index:0},{Type:'Audio',Codec:'dts',Index:1,IsDefault:true},{Type:'Audio',Codec:'ac3',Index:3},{Type:'Audio',Codec:'truehd',Index:4}]}]};
const req=(extra={})=>integratedRequest({mode:'integrated-auto',item,source:item.MediaSources[0],api,...extra});
test('DV7/high bitrate native routing selects correct compatible audio ordinal',()=>{
    assert.deepEqual(req(),{url:'http://10.0.0.2:8096/Items/film/Download',authToken:'test+token',audio:1,audioStreamIndex:3});
    assert.equal(req({options:{audioStreamIndex:3}}).audio,1);
    assert.equal(req({options:{audioStreamIndex:1}}).audio,0);
    assert.equal(req({options:{audioStreamIndex:4}}).audio,2);
});
test('ordinary mode, custom auth, transcoding, multiversion and unsupported URL fall back',()=>{
    for (const e of [{mode:'native'},{mode:'starfish'},{mode:'auto'},{manualBitrate:1000},{forceTranscode:true},{subtitleBurnIn:'all'},{options:{playbackMode:'transcode'}},{headers:()=>({Cookie:'x'})},{source:{Id:'other'}},{api:{...api,serverUrl:'https://10.0.0.2:8096'}},{item:{...item,MediaSources:[...item.MediaSources,...item.MediaSources]}}]) assert.equal(req(e),null);
    for(const u of ['http:///a','http://:8096/a','http://10.0.0.1:0/a','http://10.0.0.1:65536/a','http://10.0.0.1/a/../b','http://10.0.0.1/a#b','http://10.0.0.1@x/a','https://10.0.0.1/a']) assert.equal(plainHttp(u),false);
    for(const u of ['http://172.16.0.2:8096/a','http://jellyfin.internal/a','http://nas:8096/a','http://media_server/a','http://jellyfin.example.com/a']) assert.equal(plainHttp(u),true);
});
function mock(){let finish,owner;let state={returnValue:true,ready:true,packetsAccepted:2,positionMs:10000,durationMs:7400000,seekCount:1,frameReady:1,paused:false};const calls=[];
    const rpc=async(method,payload)=>{calls.push({method,payload});if(method==='loadTest'){owner=payload.session;state.positionMs=payload.startMs;state.seekCount=payload.startMs?1:0;state.paused=false;return new Promise(resolve=>{finish=resolve;});}if(payload.session!==owner)return {returnValue:false};if(method==='status')return {...state};if(method==='seekTo'){state.positionMs=payload.positionMs;state.seekCount++;return {returnValue:true};}if(method==='pause'){state.paused=true;return {returnValue:true};}if(method==='resume'){state.paused=false;return {returnValue:true};}if(method==='stop'){finish({returnValue:true,nativePlayback:{returnValue:true,endReason:'user_stop'}});return {returnValue:true};}return {returnValue:false};};
    return {rpc,calls,state};}
test('session uses actual native state and absolute seek, stops before reuse',async()=>{const m=mock(),events=[],s=new StarfishSession(e=>events.push(e.type),m.rpc);await s.play(req(),10000);assert.equal(s.position,10);assert.equal(s.duration,7400);assert.equal(m.calls[0].payload.audio,1);assert.equal(m.calls[0].payload.authToken,'test+token');assert.ok(!m.calls[0].payload.url.includes('?'));assert.equal(m.calls[0].payload.startMs,10000);assert.ok(events.includes('playing'));
    assert.equal(await s.seek(390000000),true);assert.equal(m.calls.filter(c=>c.method==='loadTest').length,2);assert.equal(m.calls.filter(c=>c.method==='seekTo').length,0);assert.equal(m.calls.filter(c=>c.method==='loadTest')[1].payload.startMs,39000);assert.notEqual(m.calls.filter(c=>c.method==='loadTest')[0].payload.session,m.calls.filter(c=>c.method==='loadTest')[1].payload.session);await new Promise(r=>setTimeout(r,400));assert.equal(s.position,39);assert.ok(events.includes('seeked'));await s.command('pause');await new Promise(r=>setTimeout(r,400));assert.equal(s.paused,true);await s.command('resume');await new Promise(r=>setTimeout(r,400));assert.equal(s.paused,false);await s.stop();assert.equal(s.active,null);assert.ok(!events.includes('ended'));});
test('failed startup is not reported as playing',async()=>{const events=[],s=new StarfishSession(e=>events.push(e.type),async(method)=>method==='loadTest'?{returnValue:false,code:'invalid_source'}:{returnValue:false});await assert.rejects(s.play(req()),/could not start/);assert.ok(!events.includes('playing'));assert.equal(s.active,null);});

test('paused seek restores pause; stop during restart prevents a new session',async()=>{const m=mock(),events=[],s=new StarfishSession(e=>events.push(e.type),m.rpc);await s.play(req());await s.command('pause');assert.equal(await s.seek(200000000),true);assert.equal(s.paused,true);assert.equal(m.state.paused,true);const before=m.calls.filter(c=>c.method==='loadTest').length;const seeking=s.seek(100000000);await s.stop();assert.equal(await seeking,false);assert.equal(m.calls.filter(c=>c.method==='loadTest').length,before);assert.equal(s.active,null);});

// Regression: OSD pause-on-scrub + immediate unpause during restart.
test('scrub resume survives stopped worker and starts playing at target',async()=>{const m=mock(),events=[],s=new StarfishSession(e=>events.push(e.type),m.rpc);await s.play(req());await s.command('pause');const seeking=s.seek(400000000);assert.equal(await s.command('resume'),true);assert.equal(await seeking,true);assert.equal(s.paused,false);assert.equal(m.state.paused,false);assert.equal(s.position,40);assert.equal(m.calls.filter(c=>c.method==='pause').length,1);assert.ok(events.slice(-2).includes('playing'));await s.stop();});
test('latest pause intent wins during restart gap',async()=>{const m=mock(),s=new StarfishSession(()=>{},m.rpc);await s.play(req());const seeking=s.seek(500000000);await s.command('resume');await new Promise(r=>setTimeout(r,100));await s.command('pause');assert.equal(await seeking,true);assert.equal(s.paused,true);assert.equal(m.state.paused,true);await s.stop();});
test('resume during new worker startup is not lost',async()=>{const m=mock();let held=false,release=false;const rpc=async(method,payload)=>{if(method==='loadTest'&&payload.startMs===60000)held=true;const r=await m.rpc(method,payload);if(method==='status'&&held&&!release)return {...r,frameReady:0};return r;};const s=new StarfishSession(()=>{},rpc);await s.play(req());await s.command('pause');const seeking=s.seek(600000000);while(!held)await new Promise(r=>setTimeout(r,20));await s.command('resume');release=true;assert.equal(await seeking,true);assert.equal(s.paused,false);assert.equal(m.state.paused,false);await s.stop();});

test('DTS-HD and TrueHD route to the original source; unsupported tracks are rejected',()=>{
    const original=item.MediaSources[0];
    const request=req({options:{audioStreamIndex:3}});
    assert.equal(starfishAudioKind({Codec:'dtshd'}),'ac3');
    assert.equal(starfishAudioKind({Codec:'truehd'}),'ac3');
    assert.equal(starfishAudioKind({Codec:'ac3'}),'direct');
    assert.equal(starfishAudioKind({Codec:'dts',IsExternal:true}),null);
    assert.equal(starfishTrackRequest(request,original,1).audio,0);
    assert.equal(starfishTrackRequest(request,original,4).audio,2);
    assert.equal(starfishTrackRequest(request,original,99),null);
    assert.equal(starfishTrackRequest(request,original,4).url,request.url);
});
test('switch native audio at current time, retain session routing and resume',async()=>{
    const m=mock(),s=new StarfishSession(()=>{},m.rpc);await s.play(req(),25000);
    const target=req({options:{audioStreamIndex:1}});
    assert.equal(await s.switchAudio(target),true);assert.equal(s.position,25);assert.equal(s.paused,false);
    const loads=m.calls.filter(c=>c.method==='loadTest');assert.equal(loads.length,2);assert.equal(loads[1].payload.audio,0);assert.equal(loads[1].payload.startMs,25000);assert.equal(loads[0].payload.url,loads[1].payload.url);
    assert.equal(await s.seek(500000000),true);assert.equal(m.calls.filter(c=>c.method==='loadTest').at(-1).payload.audio,0);await s.stop();
});
test('switch audio while paused preserves pause and rejects another URL',async()=>{
    const m=mock(),s=new StarfishSession(()=>{},m.rpc);await s.play(req(),12000);await s.command('pause');
    const target=req({options:{audioStreamIndex:4}});assert.equal(await s.switchAudio({...target,url:'http://10.0.0.3/a'}),false);
    assert.equal(await s.switchAudio(target),true);assert.equal(s.paused,true);assert.equal(m.calls.filter(c=>c.method==='loadTest').at(-1).payload.audio,2);await s.stop();
});

function nativeMock(refuse=false){
    const m=mock();
    m.state.nativeSeekAvailable=true;m.state.seekResult=1;m.state.seekPending=false;m.state.nativeSeekCount=0;m.state.restartSeekCount=0;
    const rpc=async(method,payload)=>{
        if(method==='seekTo'){
            if(refuse){m.calls.push({method,payload});return {returnValue:false};}
            const v=await m.rpc(method,payload);
            m.state.seekAppliedMs=payload.positionMs;m.state.presentedMs=payload.positionMs;m.state.frameReady++;m.state.audioPacketsAccepted=1;m.state.nativeSeekCount++;
            return v;
        }
        return m.rpc(method,payload);
    };
    return {...m,rpc};
}
test('native seek preserves the session, checks first presented frame and restores pause',async()=>{
    const m=nativeMock(),s=new StarfishSession(()=>{},m.rpc);await s.play(req());
    await s.command('pause');assert.equal(await s.seek(320000000),true);
    assert.equal(m.calls.filter(c=>c.method==='loadTest').length,1);
    assert.equal(m.calls.filter(c=>c.method==='seekTo').length,1);
    assert.equal(s.position,32);assert.equal(s.paused,true);assert.equal(s.getStatus().nativeSeekTotal,1);
    await s.stop();
});
test('refused native seek falls back once and disables in-place seeks for movie',async()=>{
    const m=nativeMock(true),s=new StarfishSession(()=>{},m.rpc);await s.play(req());
    assert.equal(await s.seek(250000000),true);assert.equal(m.calls.filter(c=>c.method==='loadTest').length,2);
    assert.equal(s.nativeSeekDisabled,true);assert.equal(s.getStatus().restartSeekTotal,1);
    assert.equal(await s.seek(300000000),true);assert.equal(m.calls.filter(c=>c.method==='seekTo').length,1);
    await s.stop();
});

test('audioTo keeps the worker while switching selected audio; subsequent seek uses new track',async()=>{
    const m=nativeMock();m.state.audioSwitchAvailable=true;m.state.audioSwitchCount=0;
    const rpc=async(method,payload)=>{
        if(method==='audioTo'){
            m.calls.push({method,payload});m.state.audioSwitchCount++;
            m.state.seekCount++;m.state.seekAppliedMs=m.state.positionMs;m.state.presentedMs=m.state.positionMs;m.state.frameReady++;
            return {returnValue:true};
        }
        return m.rpc(method,payload);
    };
    const s=new StarfishSession(()=>{},rpc);await s.play(req(),25000);assert.equal(await s.switchAudio(req({options:{audioStreamIndex:1}})),true);
    assert.equal(m.calls.filter(c=>c.method==='loadTest').length,1);assert.equal(m.calls.find(c=>c.method==='audioTo').payload.audio,0);
    assert.equal(s.active.request.audio,0);assert.equal(await s.seek(400000000),true);assert.equal(s.active.request.audio,0);await s.stop();
});

test('native rebuffer reports waiting and resumes without altering user pause',async()=>{
    const m=mock(),events=[],s=new StarfishSession(e=>events.push(e.type),m.rpc);
    await s.play(req());
    s.update(s.active,{...m.state,buffering:true,paused:false,rebuffers:1});
    assert.equal(s.buffering,true);assert.equal(s.paused,false);assert.ok(events.includes('waiting'));
    s.update(s.active,{...m.state,buffering:false,paused:false,rebuffers:1});
    assert.equal(s.buffering,false);assert.equal(s.paused,false);
    assert.ok(events.slice(-2).includes('playing'));await s.stop();
});

test('native token only travels as a separate credential, and query-bearing sources are ineligible', () => {
    for (const accessToken of ['',null,'bad\r\nInjected: yes','abc"','abc\\','a'.repeat(513)]) {
        assert.equal(req({api:{...api,accessToken}}),null);
    }
    assert.equal(plainHttp('http://10.0.0.2/Items/film/Download?api_key=not-a-real-key'),false);
    assert.equal(req({api:{...api,buildUrl(path){return this.serverUrl+path+'?token=bad';}}}),null);
    assert.equal(req().authToken,'test+token');
    assert.equal(starfishTrackRequest(req(), item.MediaSources[0], 1).authToken,'test+token');
});
test('USB Luna load uses an empty auth header field; network restart preserves the token',async()=>{
    const m=mock(),s=new StarfishSession(()=>{},m.rpc);
    await s.play({url:'usb:746573742e6d6b76',audio:-1});
    assert.equal(m.calls[0].payload.authToken,'');
    await s.stop();
    await s.play(req());
    assert.equal(await s.seek(200000000),true);
    const network=m.calls.filter(c=>c.method==='loadTest' && c.payload.url.startsWith('http:'));
    assert.equal(network.length,2);
    for(const c of network){assert.equal(c.payload.authToken,'test+token');assert.ok(!c.payload.url.includes('?'));}
    await s.stop();
});
