#!/usr/bin/env python3
"""Fail closed unless both services and separate app exist in one real IPK."""
import io, json, struct, sys, tarfile
from pathlib import Path
APP_ID='org.litefin.starfish'
APP='usr/palm/applications/'+APP_ID+'/'
PACKAGE='usr/palm/packages/'+APP_ID+'/packageinfo.json'
OLD_IDS=('org.litefin.app','org.litefin.starfishtest','org.litefin.phase4')
SERVICE='usr/palm/services/org.litefin.starfish.starfish/'
DISCOVERY='usr/palm/services/org.litefin.starfish.service/'
def normalize(name): return name.removeprefix('./').lstrip('/')
def fix(source, dest):
    raw=source.read_bytes(); assert raw.startswith(b'!<arch>\n'), 'Invalid IPK'
    result=bytearray(raw[:8]); pos=8; data_count=0; control_count=0
    while pos<len(raw):
        h=raw[pos:pos+60]; assert len(h)==60 and h[58:]==b'`\n'
        size=int(h[48:58]); end=pos+60+size+(size%2); assert end<=len(raw)
        name=h[:16].decode().strip().rstrip('/')
        if name=='control.tar.gz':
            control_count+=1
            with tarfile.open(fileobj=io.BytesIO(raw[pos+60:pos+60+size]),mode='r:gz') as c:
                control=next(m for m in c.getmembers() if normalize(m.name)=='control')
                fields=dict(line.split(':',1) for line in c.extractfile(control).read().decode().splitlines() if ':' in line and not line[0].isspace())
                assert fields.get('Package','').strip()==APP_ID, 'Unsafe package ID'
        if name!='data.tar.gz': result.extend(raw[pos:end]);pos=end;continue
        data_count+=1; out=io.BytesIO()
        with tarfile.open(fileobj=io.BytesIO(raw[pos+60:pos+60+size]),mode='r:gz') as a, tarfile.open(fileobj=out,mode='w:gz',format=tarfile.PAX_FORMAT) as b:
            paths={normalize(m.name):m for m in a.getmembers()}
            for n in [PACKAGE,APP+'appinfo.json',APP+'index.html',SERVICE+'services.json',SERVICE+'package.json',SERVICE+'starfish-probe',DISCOVERY+'services.json',DISCOVERY+'package.json',DISCOVERY+'service.js']:
                assert n in paths and paths[n].isfile(), 'Missing '+n
            for n in paths:
                for old in OLD_IDS:
                    assert not any(x==old or x.startswith(old+'.') for x in n.split('/')), 'Unsafe installed path: '+n
            app=json.load(a.extractfile(paths[APP+'appinfo.json']))
            assert app['id']==APP_ID and app['title']=='Litefin Starfish' and app['transparent'] is True
            pkg=json.load(a.extractfile(paths[PACKAGE]))
            assert pkg['id']==APP_ID and pkg['app']==APP_ID
            assert set(pkg['services'])=={APP_ID+'.service',APP_ID+'.starfish'}
            for prefix,sid in ((SERVICE,APP_ID+'.starfish'),(DISCOVERY,APP_ID+'.service')):
                manifest=json.load(a.extractfile(paths[prefix+'services.json']))
                assert manifest['id']==sid and [x['name'] for x in manifest['services']]==[sid]
                assert json.load(a.extractfile(paths[prefix+'package.json']))['name']==sid
            sm=json.load(a.extractfile(paths[SERVICE+'services.json']));assert sm['engine']=='native' and sm['executable']=='starfish-probe'
            commands=sm['services'][0]['commands']
            assert {c['name'] for c in commands}=={'ping','loadTest','status','pause','resume','stop','seekTo','usbBrowse','audioTo'}
            assert len(commands)==9 and all(c.get('public') is False for c in commands), 'Expected nine private commands'
            for lib in ('avformat','avcodec','avutil','swresample'):
                assert any(n.startswith(SERVICE+'lib/lib'+lib+'-wnk.so.') for n in paths),'Missing FFmpeg '+lib
            for m in a:
                blob=a.extractfile(m).read() if m.isfile() else None
                if normalize(m.name)==APP+'index.html':
                    assert b'<meta name="litefin-starfish" content="enabled">' in blob, 'Missing Starfish package marker'
                    style=b'<style id="phase4-video-fix">html[data-platform="webos"] #player-container.starfish-integrated-active{background:transparent!important;background-color:transparent!important;}</style>'
                    if b'id="phase4-video-fix"' not in blob:
                        assert b'</head>' in blob, 'Missing HTML head'
                        blob=blob.replace(b'</head>',style+b'</head>',1)
                        m.size=len(blob)
                        m.pax_headers.pop("size",None)
                if normalize(m.name)==SERVICE+'starfish-probe':
                    assert blob[:6]==b'\x7fELF\x01\x01' and struct.unpack_from('<H',blob,18)[0]==40,'Expected ARM ELF32'
                    # Sanity check the packaged service has the new security paths.
                    for marker in (b'Authorization',b'MediaBrowser Token=',b'unauthorized',b'http_transport_unavailable',SERVICE.split('/')[-2].encode()):
                        assert marker in blob, 'Missing expected native marker: '+repr(marker)
                    m.mode=0o755
                b.addfile(m,io.BytesIO(blob) if blob is not None else None)
        payload=out.getvalue();result.extend(h[:48]+str(len(payload)).encode().ljust(10,b' ')+h[58:]);result.extend(payload)
        if len(payload)%2:result.extend(b'\n')
        pos=end
    assert data_count==1 and control_count==1,'Expected one data and control archive';dest.parent.mkdir(parents=True,exist_ok=True)
    tmp=dest.with_suffix('.tmp');tmp.write_bytes(result);tmp.replace(dest);print('VERIFIED:',dest)
if __name__=='__main__':fix(Path(sys.argv[1]),Path(sys.argv[2]))
