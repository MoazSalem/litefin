// SPDX-License-Identifier: MPL-2.0
// Local USB bookmarks only; never modify Jellyfin/user playback history.
const KEY='litefin:starfish:usb-resume:v1';
const MAX_RECORDS=200;
export function usbResumeKey(file){
    if(!file||file.directory||typeof file.relativeToken!=='string'||! /^(?:[a-f0-9]{2}){1,1000}$/.test(file.relativeToken)||
       !Number.isSafeInteger(file.bytes)||file.bytes<0||!Number.isSafeInteger(file.mtime))return null;
    return JSON.stringify([file.relativeToken,file.bytes,file.mtime]);
}
export function formatUsbPosition(ms){
    const s=Math.floor(Math.max(0,ms)/1000);
    return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(n=>String(n).padStart(2,'0')).join(':');
}
export class UsbResumeStore {
    constructor(storage){
        this.storage=storage;this.records=[];
        try{
            const parsed=JSON.parse(storage?.getItem(KEY)||'[]');
            if(Array.isArray(parsed))this.records=parsed.filter(r=>r&&typeof r.key==='string'&&Number.isSafeInteger(r.positionMs)&&r.positionMs>=5000&&r.positionMs<=2147483647).slice(0,MAX_RECORDS);
        }catch(_){}
    }
    get(file){const key=usbResumeKey(file);return key?this.records.find(r=>r.key===key)?.positionMs||0:0;}
    save(file,positionMs,durationMs){
        const key=usbResumeKey(file);
        if(!key||!Number.isFinite(positionMs)||!Number.isFinite(durationMs)||durationMs<=0)return;
        const pos=Math.floor(positionMs);
        if(pos<5000||pos>=durationMs-2000||pos>2147483647){this.clear(file);return;}
        if(this.get(file)===pos)return;
        this.records=[{key,positionMs:pos},...this.records.filter(r=>r.key!==key)].slice(0,MAX_RECORDS);
        this.flush();
    }
    clear(file){
        const key=usbResumeKey(file);if(!key||!this.records.some(r=>r.key===key))return;
        this.records=this.records.filter(r=>r.key!==key);this.flush();
    }
    flush(){try{this.storage?.setItem(KEY,JSON.stringify(this.records));}catch(_){}}
}
