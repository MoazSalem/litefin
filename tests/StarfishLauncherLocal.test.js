import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isStarfishEnabled, singleFileSource, isProfile7, shouldLaunchStarfish, buildStarfishRequest, launchStarfish, markStarfishBackgrounded, consumeStarfishReturn } from '../src/webos/StarfishLauncher.js';
const movie = (profile = 7) => ({Id:'movie-id',Type:'Movie',Name:'A film',MediaSources:[{Protocol:'File',MediaStreams:[{Type:'Video',Codec:'hevc',DvProfile:profile}]}]});
const decide = (item, extra = {}) => shouldLaunchStarfish({item, mode:'auto', ...extra});
test('auto matches explicit DV7, not ambiguous HDR or other DV profiles', () => {
    assert.equal(decide(movie(7)),true);
    for (const p of [5,8,0,null]) assert.equal(decide(movie(p)),false);
    const m=movie(null);m.MediaSources[0].MediaStreams[0].VideoDoViTitle='Dolby Vision Profile 7.6';
    assert.equal(isProfile7(m),true);
    m.MediaSources[0].MediaStreams[0].DvProfile=8;
    assert.equal(isProfile7(m),false);
});
test('native default, explicit starfish mode and unsupported item safeguards',()=>{
    assert.equal(decide(movie(),{mode:'native'}),false);
    assert.equal(decide(movie(8),{mode:'starfish'}),true);
    for(const key of ['ghostMode','isShufflePlay','targetItem','syncPlay','forceTranscode','customHeaders']) assert.equal(decide(movie(),{[key]:true}),false);
    const m=movie();m.UserData={PlaybackPositionTicks:1};assert.equal(decide(m),true);assert.equal(decide(m,{resume:true}),true);
    m.MediaSources.push(m.MediaSources[0]);assert.equal(singleFileSource(m),null);
    const remote=movie();remote.MediaSources[0].Protocol='Http';assert.equal(singleFileSource(remote),null);
    assert.equal(singleFileSource({...movie(),Type:'TvChannel'}),null);
});
test('original-file URL and correct launch params',()=>{
    const api={serverUrl:'http://10.0.0.2:8096',accessToken:'test+token',buildUrl(path){return this.serverUrl+path;}};
    assert.deepEqual(buildStarfishRequest(api,movie()),{uri:'http://10.0.0.2:8096/Items/movie-id/Download?api_key=test%2Btoken',title:'A film',returnToLitefin:true});
    assert.throws(()=>buildStarfishRequest({...api,serverUrl:'http://localhost:8096'},movie()));
    assert.throws(()=>buildStarfishRequest({...api,accessToken:''},movie()));
});
test('USB launch and successful/failed webOS service response',async()=>{
    const params={browse:'',returnToLitefin:true};
    await launchStarfish(params,{request(uri,opts){assert.equal(uri,'luna://com.webos.applicationManager');assert.equal(opts.method,'launch');assert.deepEqual(opts.parameters,{id:'org.litefin.starfishtest',params});opts.onSuccess({returnValue:true});}});
    await assert.rejects(launchStarfish(params,{request(uri,opts){opts.onSuccess({returnValue:false});}}));
    await assert.rejects(launchStarfish(params,{request(uri,opts){opts.onFailure({});}}));
    await assert.rejects(launchStarfish(params,null));
});

test('resume and explicit track selection with Jellyfin report metadata',()=>{
    const api={serverUrl:'http://10.0.0.2:8096',accessToken:'abc123',deviceId:'tv-1',buildUrl(path){return this.serverUrl+path;}};
    const m=movie(); m.UserData={PlaybackPositionTicks:123456780}; m.MediaSources[0].Id='source-1';
    m.MediaSources[0].MediaStreams.push({Type:'Audio',Index:2},{Type:'Subtitle',Index:3,IsExternal:true});
    const r=buildStarfishRequest(api,m,{resume:true,audioStreamIndex:2,subtitleStreamIndex:-1});
    assert.equal(r.startUs,12345678); assert.equal(r.audioIndex,2); assert.equal(r.subtitleIndex,-1);
    assert.equal(r.report.itemId,m.Id); assert.equal(r.report.mediaSourceId,'source-1');
    assert.equal(r.report.api_key,'abc123'); assert.match(r.report.playSessionId,/^[a-f0-9]{32}$/);
    const restart=buildStarfishRequest(api,m,{subtitleStreamIndex:3});
    assert.equal(restart.startUs,undefined); assert.equal(restart.subtitleIndex,undefined);
    assert.equal(buildStarfishRequest({...api,isEmby:()=>true},m).report,undefined);
});

// A real foreground cycle is consumed once; later ordinary TV wakeups still reload.
const success = {request(uri, opts){opts.onSuccess({returnValue:true});}};
const usb = {browse:'',returnToLitefin:true};
test('Starfish return is one-shot for USB and network playback', async () => {
    for (const params of [usb, {uri:'http://10.0.0.2/video.mkv',returnToLitefin:true}]) {
        await launchStarfish(params,success);
        markStarfishBackgrounded();
        assert.equal(consumeStarfishReturn(),true);
        markStarfishBackgrounded();
        assert.equal(consumeStarfishReturn(),false);
    }
});
test('visibility can change before webOS confirms launch', async () => {
    await launchStarfish(usb,{request(uri,opts){markStarfishBackgrounded();opts.onSuccess({returnValue:true});}});
    assert.equal(consumeStarfishReturn(),true);
});
test('no suppression for failed, expired or non-returning launches', async () => {
    await assert.rejects(launchStarfish(usb,{request(uri,opts){markStarfishBackgrounded();opts.onFailure({});}}));
    assert.equal(consumeStarfishReturn(),false);
    await launchStarfish(usb,success);
    markStarfishBackgrounded(Date.now()+31000);
    assert.equal(consumeStarfishReturn(),false);
    await launchStarfish({browse:''},success);
    markStarfishBackgrounded();
    assert.equal(consumeStarfishReturn(),false);
});
test('no foreground suppression without prior background, long playback still qualifies', async () => {
    await launchStarfish(usb,success);
    assert.equal(consumeStarfishReturn(),false);
    await launchStarfish(usb,success);
    markStarfishBackgrounded();
    markStarfishBackgrounded(Date.now()+3600000);
    assert.equal(consumeStarfishReturn(),true);
});


test('Starfish and USB are opt-in and remain disabled for unknown modes', () => {
    for (const mode of [undefined, null, '', 'native', 'unknown']) {
        assert.equal(isStarfishEnabled(mode), false);
        assert.equal(shouldLaunchStarfish({ item: movie(), mode }), false);
    }
    assert.equal(isStarfishEnabled('auto'), true);
    assert.equal(isStarfishEnabled('starfish'), true);
    const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
    assert.match(source('utils/PlayerSettings.js'), /starfishLaunchMode: 'native'/);
    const sidebar = source('components/Sidebar.js');
    assert.match(sidebar, /id="sidebar-usb" tabindex="-1" style="display: none;"/);
    assert.match(sidebar, /if \(!platformInfo\.isWebOS \|\| !isStarfishEnabled\(PlayerSettings\.get\('starfishLaunchMode'\)\)\) return;/);
    assert.equal((sidebar.match(/const usbDisabled = id === 'usb' && !isStarfishEnabled/g) || []).length, 2);
    assert.match(source('utils/SidebarLayoutManager.js'), /if \(!platformInfo\.isWebOS \|\| !isStarfishEnabled/);
});
