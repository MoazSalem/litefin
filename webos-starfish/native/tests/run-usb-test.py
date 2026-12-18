import json, pathlib, subprocess, tempfile
base=pathlib.Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as temp:
    root=pathlib.Path(temp)/'usb'; root.mkdir(); disk=root/'sdb1'; disk.mkdir(); (disk/'Фильм "тест".MKV').write_bytes(b'test'); (disk/'other.txt').write_text('not video'); (disk/'escape.mkv').symlink_to('/etc/passwd'); (disk/'$RECYCLE.BIN').mkdir(); (disk/'folder').mkdir()
    exe=pathlib.Path(temp)/'test'; subprocess.run(['cc','-std=c11','-Wall','-Wextra','-Werror',f'-DUSB_ROOT="{root}"','-I'+str(base/'src'),str(base/'src/usb_browser.c'),str(base/'tests/test-usb.c'),'-o',str(exe)],check=True)
    def call(*args):return subprocess.run([str(exe),*args],capture_output=True,text=True)
    def browse(token):return json.loads(call(token).stdout)
    assert browse('')['entries'][0]['name']=='sdb1'
    data=browse('sdb1'.encode().hex()); assert data['returnValue'] and data['count']==2
    names={e['name']:e for e in data['entries']}; assert set(names)=={'Фильм "тест".MKV','folder'}
    entry=names['Фильм "тест".MKV']; assert call(entry['token'],'0').returncode==0
    assert call('sdb1/escape.mkv'.encode().hex(),'0').returncode!=0
    assert call('../etc/passwd'.encode().hex(),'0').returncode!=0
    assert call('00','0').returncode!=0
    assert call('sdb1/other.txt'.encode().hex(),'0').returncode!=0
    assert call('sdb1/folder'.encode().hex(),'0').returncode!=0
    assert not browse('abcd')['returnValue']
    print('USB: 10 assertions passed (temporary filesystem; not TV)')
