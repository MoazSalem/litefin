import { readLibrarySource } from './helpers/readLibrarySource.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadVisibleLibraryPosters } from '../src/utils/LibraryPosterResume.js';

const image = (src, extra={}) => ({dataset:{src}, isConnected:true, ...extra});
const row = (top,bottom,imgs,left=0,right=1600) => ({
    getBoundingClientRect:()=>({top,bottom,left,right}),
    querySelectorAll(selector) {
        assert.equal(selector,'img[data-src]:not(.loaded):not([data-lazy-loading])');
        return imgs.filter(i=>!i.loaded && !i.pending);
    }
});
const grid = rows=>({querySelectorAll(selector){
    assert.equal(selector,'.virtual-grid-row:not([data-skeleton="true"])');
    return rows.filter(r=>!r.skeleton);
}});
const viewport = (top=0,bottom=1080,left=50,right=1920)=>({getBoundingClientRect:()=>({top,bottom,left,right})});

test('loads only viewport rows even when pagination or sidebar holds focus',()=>{
    const loaded=[], a=image('a'),b=image('b'),c=image('c');
    const g=grid([row(-300,-10,[image('above')]),row(-20,120,[a]),row(120,600,[b]),row(600,1100,[c]),row(1100,1500,[image('below')])]);
    assert.equal(loadVisibleLibraryPosters(g,viewport(),{forceLoad(i,immediate){assert.equal(immediate,true);loaded.push(i.dataset.src);}},1920,1080),3);
    assert.deepEqual(loaded,['a','b','c']);
});
test('ignores loaded, pending, disconnected, missing URL and skeleton images',()=>{
    const loaded=[];
    const g=grid([row(5,100,[image('a',{loaded:true}),image('b',{pending:true}),image('c',{isConnected:false}),image(''),image('d')]),{...row(200,400,[image('skeleton')]),skeleton:true}]);
    assert.equal(loadVisibleLibraryPosters(g,viewport(),{forceLoad(i){loaded.push(i.dataset.src);}},1920,1080),1);
    assert.deepEqual(loaded,['d']);
});
test('does not load hidden or horizontally clipped rows',()=>{
    const loader={forceLoad(){assert.fail('unexpected load');}};
    const g=grid([row(0,0,[image('zero')]),row(10,100,[image('left')],0,20),row(100,200,[image('right')],1920,2100)]);
    assert.equal(loadVisibleLibraryPosters(g,viewport(),loader,1920,1080),0);
    assert.equal(loadVisibleLibraryPosters(g,viewport(0,0),loader,1920,1080),0);
});
test('subsequent pass uses current geometry and skips already started requests',()=>{
    const a=image('a'), b=image('b'), loaded=[];
    let y=0;
    const r=row(0,100,[a]);r.getBoundingClientRect=()=>({top:y,bottom:y+100,left:100,right:200});
    const loader={forceLoad(i){loaded.push(i.dataset.src);i.pending=true;}};
    const g=grid([r,row(100,200,[b])]);
    loadVisibleLibraryPosters(g,viewport(),loader,1920,1080);
    y=200;
    loadVisibleLibraryPosters(g,viewport(),loader,1920,1080);
    assert.deepEqual(loaded,['a','b']);
});
test('webOS recovery is wired to foreground and both kept/rebuilt routes without route reload',()=>{
    const source=readLibrarySource('LibraryEvents', 'LibraryPage', 'navigation/LibraryKeepAlive', 'navigation/LibraryNavigation');
    assert.match(source,/_onAppVisible = \(\) => \{[\s\S]*?if \(platformInfo\.isWebOS\) this\._schedulePosterResume\(\);/);
    assert.match(source,/reobserveImages\(\) \{[\s\S]*?if \(platformInfo\.isWebOS\) \{\s*this\._schedulePosterResume\(\);/);
    assert.match(source,/onScrollFocusRestored\(\) \{[\s\S]*?if \(platformInfo\.isWebOS\) this\._schedulePosterResume\(\);/);
    const fn=source.slice(source.indexOf('    _schedulePosterResume() {'),source.indexOf('    _cancelPosterResume() {'));
    assert.match(fn,/document\.hidden \|\| router\.getCurrentPage\(\) !== this/);
    assert.doesNotMatch(fn,/router\.reload|scrollTop\s*=|focusElement\(/);
    assert.match(source,/onSuspend\(\) \{\s*this\._cancelPosterResume\(\);/);
    assert.match(source,/onDestroyed\(\) \{\s*this\._isDestroyed = true;\s*this\._cancelPosterResume\(\);/);
});
