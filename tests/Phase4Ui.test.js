import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {normalizeStarfishMode,isStarfishEnabled} from '../src/webos/StarfishMode.js';
import {UsbOsdPlayer} from '../src/webos/UsbOsdPlayer.js';

const read=p=>readFileSync(new URL('../src/'+p,import.meta.url),'utf8');
function loadClass(name,globals={}){
    const source=read('player/osd/'+name+'.js').replace(/^import .*;\s*$/gm,'').replace('export default class','class');
    return vm.runInNewContext(source+'\n'+name,{...globals});
}
function mockEl(){
    return {classList:{add(){},remove(){},contains(){return true;}},addEventListener(){},querySelectorAll(){return [];},innerHTML:''};
}
test('three integrated modes migrate old companion settings without launching it',()=>{
    for(const [old,expected] of [['native','native'],['auto','integrated-auto'],['starfish','integrated'],['integrated-auto','integrated-auto'],['integrated','integrated'],['invalid','native']]){
        assert.equal(normalizeStarfishMode(old),expected);
        assert.equal(isStarfishEnabled(old),expected!=='native');
    }
});
test('USB menus mount in the visible local player; other pages still mount in body',()=>{
    const local=[],stock=[];
    const BaseMenu=loadClass('BaseMenu',{logger:{create:()=>({})},document:{body:{appendChild:e=>stock.push(e)}}});
    const m=new BaseMenu({_config:{localPlayback:true},_playerPage:{el:{appendChild:e=>local.push(e)}}});
    m.$el={id:'local'};m.mountMenuOverlay();
    const n=new BaseMenu({_config:{localPlayback:false},_playerPage:{el:{appendChild:e=>local.push(e)}}});
    n.$el={id:'stock'};n.mountMenuOverlay();
    assert.deepEqual(local,[m.$el]);assert.deepEqual(stock,[n.$el]);
});
test('USB gear uses the five real menu options; regular Litefin menu is unchanged',()=>{
    class BaseMenu { constructor(osd){this.osd=osd;this.$el=null;this.focusIndex=0;} mountMenuOverlay(){} }
    const Menu=loadClass('SettingsMenu',{BaseMenu,document:{createElement:mockEl},i18n:{t:x=>x},osdIcons:{}});
    const m=new Menu({_config:{localPlayback:true}});m.render();
    const ids=html=>[...html.matchAll(/data-id="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual(ids(m.$el.innerHTML),['audio','subtitles','repeatMode','subtitleAppearance','playbackInfo']);
    const n=new Menu({_config:{}});n.render();assert.equal(ids(n.$el.innerHTML).length,9);
});
test('webOS PlaybackInfo scrolls to final row, preserves offset and returns to top',()=>{
    const Info=loadClass('PlaybackInfo',{BaseMenu:class{constructor(osd){this.osd=osd;}},platformInfo:{isWebOS:true}});
    const c={scrollTop:0,scrollHeight:1000,clientHeight:450};const hint={hidden:true};
    const info=new Info({_cachedOverlayRow:[],_currentFocusIndex:0});info.isVisible=true;
    info.$el={querySelector:s=>s==='#playbackInfoContent'?c:hint};
    for(let i=0;i<10;i++)assert.equal(info.handleKey('down'),true);
    assert.equal(c.scrollTop,550);info._restoreScroll(c,550);assert.equal(c.scrollTop,550);assert.equal(hint.hidden,false);
    for(let i=0;i<10;i++)info.handleKey('up');assert.equal(c.scrollTop,0);
    c.scrollHeight=200;info._restoreScroll(c,25);assert.equal(c.scrollTop,0);assert.equal(hint.hidden,true);
});
test('local repeat never mutates Jellyfin queue; text subtitle settings callback is real',()=>{
    let styles=0;const e={textContent:'',hidden:true,style:{}};
    const p=new UsbOsdPlayer({position:0,active:{lastStatus:{format:{outputDvProfile:8}}}}, {},e,(_,hdr)=>{assert.equal(hdr,true);styles++;});
    assert.equal(p.getRepeatMode(),'RepeatNone');assert.equal(p.setRepeatMode('RepeatAll'),false);
    assert.equal(p.setRepeatMode('RepeatOne'),true);assert.equal(p.getRepeatMode(),'RepeatOne');
    p.refreshSubtitles();assert.equal(styles,1);
});
test('USB CSS uses shared themes and Chromium 79-safe insets',()=>{
    const css=read('styles/usb-playback.css');
    for(const token of ['--jf-background-alt','--jf-text-primary','--jf-btn-primary-focus-bg','--jf-btn-primary-focus-color','--jf-border-radius'])assert.ok(css.includes(token),token);
    assert.match(css,/\.phase4-usb\s*\{[^}]*top:\s*0;[^}]*bottom:\s*0;/s);
    const osd=read('styles/player-osd.css');
    assert.match(osd,/phase4-usb-player \.osd-btn[^\n]*:not\(\[data-action="audio"\]\)[^\n]*:not\(\[data-action="subtitles"\]\)/);
});
test('sidebar visibility is checked in both layouts and refreshed when mode changes',()=>{
    const s=read('components/Sidebar.js');
    assert.equal((s.match(/id === 'usb' && !isStarfishEnabled/g)||[]).length,2);
    assert.match(s,/eventBus\.on\('pref:starfishLaunchMode'/);
    assert.match(s,/eventBus\.off\('pref:starfishLaunchMode'/);
    const config=read('pages/settings/tabs/PlayerTab.js').split("starfish-launch-mode-select', [")[1].split('], PlayerSettings')[0];
    assert.equal((config.match(/value:/g)||[]).length,3);assert.equal((config.match(/description:/g)||[]).length,3);
});

test('USB track menu writes untrusted title via textContent, ordinary renderer stays unchanged',async()=>{
    const malicious='<img src=x onerror=alert(1)> & Дубляж';
    const label={textContent:''};
    const button={querySelector:()=>label,addEventListener(){}};
    const el={innerHTML:'',querySelectorAll:()=>[button],querySelector:()=>null};
    class BaseMenu { constructor(osd){this.osd=osd;this.$el=el;} updateFocus(){} }
    const Menu=loadClass('TrackMenu',{BaseMenu,i18n:{t:x=>x},languageManager:{hasFavorites:()=>false},platformInfo:{isWebOS:true},PlayerSettings:{get:()=>false}});
    const player={localPlayback:true,backendType:'starfish',getAudioTracks:()=>[{Index:0,DisplayTitle:malicious,Codec:'ac3'}]};
    const m=new Menu({player,currentAudioIndex:0});m.type='audio';m.updateFocus=()=>{};
    await m.render();
    assert.ok(!el.innerHTML.includes(malicious));assert.equal(label.textContent,malicious);
    player.localPlayback=false;
    player.getAudioTracks=()=>[{Index:0,DisplayTitle:'Jellyfin track',Codec:'ac3'}];
    await m.render();
    assert.ok(el.innerHTML.includes('Jellyfin track'));
});
