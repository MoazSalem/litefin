import io, json, tarfile, struct, tempfile, subprocess
from pathlib import Path
root=Path(__file__).resolve().parent;app='org.litefin.starfish';ap='usr/palm/applications/'+app+'/';sv='usr/palm/services/'+app;pkg='usr/palm/packages/'+app+'/packageinfo.json'
def j(x): return json.dumps(x).encode()
def tgz(files):
    o=io.BytesIO()
    with tarfile.open(fileobj=o,mode='w:gz',format=tarfile.PAX_FORMAT) as t:
        for path,blob in files.items():
            m=tarfile.TarInfo(path);m.size=len(blob);t.addfile(m,io.BytesIO(blob))
    return o.getvalue()
def ar(members):
    o=bytearray(b'!<arch>\n')
    for n,b in members.items():
        o.extend((n+'/').ljust(16).encode()+b'0'.ljust(12)+b'0'.ljust(6)+b'0'.ljust(6)+b'100644'.ljust(8)+str(len(b)).encode().ljust(10)+b'`\n'+b+(b'\n' if len(b)%2 else b''))
    return bytes(o)
elf=bytearray(64);elf[:6]=b'\x7fELF\x01\x01';struct.pack_into('<H',elf,18,40)
files={pkg:j({'id':app,'app':app,'services':[app+'.starfish',app+'.service']}),ap+'appinfo.json':j({'id':app,'title':'Litefin Starfish','transparent':True}),ap+'index.html':b'<html><head><meta name="litefin-starfish" content="enabled"></head><body></body></html>' ,sv+'.starfish/starfish-probe':bytes(elf)+b'Authorization MediaBrowser Token= unauthorized http_transport_unavailable org.litefin.starfish.starfish',sv+'.service/service.js':b'//test'}
for suffix in ('.service','.starfish'):
    name=app+suffix;files[sv+suffix+'/package.json']=j({'name':name});files[sv+suffix+'/services.json']=j({'id':name,'services':[{'name':name,'commands':[{'name':command,'public':False} for command in ('ping','loadTest','status','pause','resume','stop','seekTo','usbBrowse','audioTo')]}],'engine':'native','executable':'starfish-probe'})
for lib in ['avformat','avcodec','avutil','swresample']:files[sv+'.starfish/lib/lib'+lib+'-wnk.so.63']=b'fixture'
with tempfile.TemporaryDirectory() as td:
    p=Path(td);src=p/'src.ipk';dst=p/'out.ipk'
    def write(id):src.write_bytes(ar({'debian-binary':b'2.0\n','control.tar.gz':tgz({'control':b'Package: '+id.encode()+b'\n'}),'data.tar.gz':tgz(files)}))
    write(app);subprocess.run(['python3',str(root/'VERIFY-AND-FIX-IPK.py'),str(src),str(dst)],check=True)
    raw=dst.read_bytes();pos=8
    while pos<len(raw):
        h=raw[pos:pos+60];size=int(h[48:58]);payload=raw[pos+60:pos+60+size];pos+=60+size+size%2
        if h[:16].decode().strip().rstrip('/')=='data.tar.gz':
            with tarfile.open(fileobj=io.BytesIO(payload),mode='r:gz') as t:
                assert b'id="phase4-video-fix"' in t.extractfile(ap+'index.html').read();assert t.getmember(sv+'.starfish/starfish-probe').mode==0o755
    write('org.litefin.app');res=subprocess.run(['python3',str(root/'VERIFY-AND-FIX-IPK.py'),str(src),str(p/'bad.ipk')],capture_output=True);assert res.returncode!=0 and not (p/'bad.ipk').exists()
    write('org.litefin.phase4');res=subprocess.run(['python3',str(root/'VERIFY-AND-FIX-IPK.py'),str(src),str(p/'old.ipk')],capture_output=True);assert res.returncode!=0 and not (p/'old.ipk').exists()
print('PASS: isolated package, exact video CSS, native executable permission; stable ID rejected (synthetic IPK)')
