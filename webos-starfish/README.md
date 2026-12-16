# Integrated Starfish (webOS-only review)

This is an **opt-in, draft architecture**, a follow-up to companion [PR #720](https://github.com/MoazSalem/litefin/pull/720).
It is a single webOS **IPK** with the existing web application and a separately
registered native Luna service in the same package. It is not a second
application, an Android APK, a browser replacement, or a public SDK player.

## Architecture and scope

- `src/player/core/StarfishPlayer.js`: adapter over WebOSPlayer; existing HTML OSD,
  Jellyfin session reporting and normal player remain in Litefin.
- `src/webos/StarfishSession.js`: service events/status, pause, resume, seek and
  audio switching with restart fallback. The service retains buffer/decoder state
  where the device supports native seeking.
- `src/webos/StarfishRouting.js`: opt-in routing for a single original movie/episode
  file (H.264/HEVC, MKV/MP4/M4V), private IPv4 HTTP Jellyfin original-file endpoint.
  Auto mode additionally requires P7 or ≥50 Mbps. Unsupported inputs use the
  normal Litefin selection at routing time; after native start a failure is
  reported, not silently relabelled as successful playback.
- `native/`: GPL-3.0-or-later service, copied from the working Phase4 Buffered
  source. FFmpeg demux/bitstream conversion, bounded separate A/V packet queues
  and feeder, thread-safe commands, Wayland surface export, firmware Starfish
  API, local audio conversion and Dolby Vision RPU conversion. No video re-encode.
- `phase3d-reference/`: exact source/header subset used by the native build and
  HTTP tests; original standalone Phase3D asynchronous HTTP/Range read-ahead and
  logging code. No standalone executable, assets, or companion launcher.
- `UsbPlayback.js`, `UsbOsdPlayer.js`: local USB browser and the Litefin OSD with
  implemented local controls; server-only actions are intentionally hidden.
- Normal builds do not ship the native service. Starfish settings and USB menu
  additionally require an explicit marker injected into the opt-in package.
  Default mode is Off. Ordinary app ID, default build commands, and Android,
  Tizen, desktop and plugin package paths are unchanged.

## Build the separate review IPK (Windows + WSL)

Prerequisites: webOS CLI (ares-package via npm lockfile), Node/npm, Git,
Windows PowerShell, WSL Ubuntu with Python 3, CMake, C/C++ tools, Rust/Cargo
(including armv7-unknown-linux-gnueabi target), and the openlgtv ARM Buildroot SDK.
The existing user-tested FFmpeg 9.0 HTTP/TCP prefix is reused if it matches
its pinned configure stamp. A first build may require network downloads.
See native/BUILD-NATIVE.sh and phase3d-reference/tools/build-ffmpeg.sh.

On a committed review branch, from the repository root in **PowerShell**:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\webos-starfish\BUILD-REVIEW.ps1
```

The script exports HEAD into a disposable Windows staging directory, adjusts
only the staging webOS identity to `org.litefin.phase4` (title Litefin Phase4),
builds the native service inside WSL, runs tests, builds the normal webOS
variant, and verifies/fixes the IPK. It does not install, push, or modify the
source checkout. No interactive WSL shell or HTTP server is required for
Jellyfin and USB viewing. The resulting IPK is under `webos-starfish/fixed/`.
**It replaces an existing experimental org.litefin.phase4 app if installed**;
it does not replace org.litefin.app or org.litefin.starfishtest.
This review wrapper has not been executed with a Windows/ARM SDK in the
preparation environment.

Optional host checks (Linux / WSL, from repo root):
```sh
node --test tests/Phase4Starfish.test.js tests/Phase4Ui.test.js tests/Phase4Usb.test.js tests/StarfishAvailability.test.js
bash webos-starfish/native/tests/run-mock.sh
python3 webos-starfish/native/tests/run-usb-test.py
bash webos-starfish/native/tests/run-http-test.sh
python3 webos-starfish/TEST-IPK.py
```

## Tested vs. not yet tested

Earlier working Phase4 Buffered was tested on LG OLED77B1PVA, firmware
03.60.96: Dolby Vision playback, DTS to AC-3, native seeks, original OSD.
A user screenshot showed a source of 82,943 MiB / 103 Mbps; 93.9 Mbps video,
P7 → P8, DTS → AC-3 640 kbps 6 → 6, 2 native seeks / 0 restarts, 0 rebuffers
at the instant sampled. These are observations, not a universal performance
guarantee. The last USB OSD/theme and information scrolling changes, the
rebased review tree, the staging wrapper and other TV models need TV testing.
Host mocks do not exercise LG hardware or LS2 permissions.

## Explicit non-goals / review blockers

- P7 to P8.1 rewrites RPU metadata and drops the enhancement layer; full FEL
  reconstruction is not implemented. P8.1 and HDR handling still require device
  compatibility checks. DTS/TrueHD → AC-3 is lossy, not bitstream passthrough.
- Limited local OSD: implemented seek, audio selection, playback info,
  repeat-one and supported text subtitles; no Jellyfin-specific queue,
  syncplay, server quality, chapters or online services for USB. Other local
  subtitle formats, every remote mapping and firmware are not guaranteed.
- HTTP only on selected private IPv4 origins. Jellyfin token is carried as
  a query parameter in cleartext HTTP, as in the test path. Do not use on
  untrusted networks. The fast HTTP reader disables redirects; its FFmpeg
  fallback has a protocol whitelist but its redirect destination needs review.
  Verify LS2 caller authorization, token privacy (including logs), service
  manifest behavior, and USB access/symlink races before release. The service
  exposes private commands and a playback session token; that alone is not a
  complete authorization audit.
- Native APIs are firmware-specific, not a guaranteed documented LG SDK ABI.
  Initial scope is the verified ARM32 soft-float LG generation, not all LG TVs.
  No system libraries are distributed, no root is requested or needed on the
  tested television. Dev Mode deployment is not evidence of store acceptance.
- Review license/redistribution obligations before merging or publishing a
  binary: Litefin MPL-2.0, native/reference GPL-3.0-or-later, dynamically linked
  FFmpeg LGPL-2.1-or-later, Rust dependency and curl notices included.
  See native/THIRD-PARTY-NOTICES.md and phase3d-reference/LICENSING.md.
  Offer corresponding source, including exact FFmpeg source/config and changes,
  for any real distribution. The source-only draft does not settle project
  licensing or LGPL distribution compliance. The copied historical notices
  also mention standalone-kit components that are **not** in this subset.
- No CI/default release pipeline change. English and Russian new strings are
  supplied, other locales fall back to English. More localization and UI style
  cleanup are welcome before merging.

Native provenance: Litefin-Phase4-Buffered-source.zip, native
source files (only whitespace-only cleanup in two files and the notices) and required Phase3D reference files (build/wrapper documentation
added separately). The web UI is from the subsequent Phase4 Buffered UI
patch, applied to upstream development; old companion launch code and already
merged changes are excluded.
