"""Host-only regression for USB bookmark identity, independent of mount access."""
import json
import os
import pathlib
import subprocess
import tempfile

base = pathlib.Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as temp:
    root = pathlib.Path(temp) / "usb"
    root.mkdir()
    disk = root / "sda" / "sda1"
    disk.mkdir(parents=True)
    filename = 'Film "test".MKV'
    movie = disk / filename
    movie.write_bytes(b"test")
    os.utime(movie, (12345, 12345))
    mounts = pathlib.Path(temp) / "mounts"
    mounts.write_text("")
    exe = pathlib.Path(temp) / "test-usb"
    subprocess.run([
        "cc", "-std=c11", "-Wall", "-Wextra", "-Werror",
        f'-DUSB_ROOT="{root}"', f'-DUSB_MOUNTS="{mounts}"',
        "-I" + str(base / "src"), str(base / "src" / "usb_browser.c"),
        str(base / "tests" / "test-usb.c"), "-o", str(exe)
    ], check=True)

    def token(path):
        return str(path).encode().hex()

    def entry(d):
        result = subprocess.run(
            [str(exe), token(d.relative_to(root))],
            capture_output=True, text=True, check=True,
        )
        data = json.loads(result.stdout)
        assert data["returnValue"] and data["count"] == 1
        item = data["entries"][0]
        assert item["name"] == filename and item["bytes"] == 4 and item["mtime"] == 12345
        assert subprocess.run([str(exe), item["token"], "0"], capture_output=True).returncode == 0
        return item

    # Bookmarks have a mount-relative ID when a matching mount exists.
    mounts.write_text(f"/dev/sda1 {disk} ntfs rw 0 0\n")
    a = entry(disk)
    assert a["relativeToken"] == token(filename)
    (root / "sda").rename(root / "sdb")
    disk = root / "sdb" / "sda1"
    disk.rename(disk.with_name("sdb1"))
    disk = disk.with_name("sdb1")
    mounts.write_text(f"/dev/sdb1 {disk} ntfs rw 0 0\n")
    b = entry(disk)
    assert a["token"] != b["token"]
    assert a["relativeToken"] == b["relativeToken"]
    # Even a stale or missing mount table must not block real readable files.
    mounts.write_text(f"/dev/sda1 {root}/sda/sda1 ntfs rw 0 0\n")
    assert entry(disk)["relativeToken"] == token(disk.relative_to(root) / filename)
    mounts.write_text("")
    assert entry(disk)["relativeToken"] == token(disk.relative_to(root) / filename)
    mounts.unlink()
    assert entry(disk)["relativeToken"] == token(disk.relative_to(root) / filename)
    print("USB resume metadata and unfiltered legacy browsing: passed")
