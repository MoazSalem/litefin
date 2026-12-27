import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../src/player/osd/PlaybackInfo.js',import.meta.url),'utf8')
    .replace(/^import .*;\s*$/gm,'').replace('export default class','class');

function element(){
    return {children:[],textContent:'',innerHTML:'',scrollTop:0,scrollHeight:100,clientHeight:100,
        appendChild(child){this.children.push(child);},append(...children){this.children.push(...children);}};
}
function render({localPlayback=false,backendType='starfish',rate}={}){
    const content=element();
    const Info=vm.runInNewContext(source+'\nPlaybackInfo',{
        BaseMenu:class{constructor(osd){this.osd=osd;this.player=osd.player;}},
        platformInfo:{isWebOS:true},i18n:{t:key=>key},document:{createElement:element}
    });
    const player={localPlayback,backendType,getCurrentMediaSource:()=>null,
        getNativeStatus:()=>({format:{video:'HEVC',width:3840,height:2160},videoOutputBitrate:rate}),
        getSubtitleRendererName:()=>'',getDurationTicks:()=>100000000};
    const info=new Info({player});info.isVisible=true;info.$el={querySelector:key=>key==='#playbackInfoContent'?content:null};
    info.update();
    if(localPlayback){
        for(const section of content.children){
            for(const row of section.children){
                if(row.children[0]?.textContent==='StarfishVideoOutputBitrate')return row.children[1].textContent;
            }
        }
        return undefined;
    }
    return content.innerHTML.match(/>StarfishVideoOutputBitrate<\/span>\s*<span class="pi-value">([^<]*)/m)?.[1];
}
test('network and USB show the measured post-processing bitrate',()=>{
    assert.equal(render({rate:72345000}),'72.3 Mbps');
    assert.equal(render({localPlayback:true,rate:80000000}),'80.0 Mbps');
});
test('no measurement, invalid value or previous native service show no fabricated bitrate',()=>{
    for(const rate of [undefined,null,0,-1,Infinity,'not a number']){
        assert.equal(render({rate}),'—');
        assert.equal(render({localPlayback:true,rate}),'—');
    }
});
test('other playback backends have no Starfish bitrate row',()=>{
    assert.equal(render({backendType:'webos',rate:80000000}),undefined);
});
test('new label is available in English and Russian',()=>{
    for(const lang of ['en-us','ru']){
        const locale=JSON.parse(readFileSync(new URL('../src/locales/'+lang+'.json',import.meta.url),'utf8'));
        assert.ok(locale.StarfishVideoOutputBitrate);
    }
});
