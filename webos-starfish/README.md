# Integrated Starfish (webOS-only review)

This is an **opt-in, draft architecture**, a follow-up to companion [PR #720](https://github.com/MoazSalem/litefin/pull/720).
It is a separate experimental webOS **IPK** with the Litefin web application and
a native Luna service in the same package. It installs alongside ordinary Litefin
under app ID `org.litefin.starfish`; it is not an Android APK, a browser
replacement, or a public SDK player.

## Architecture and scope

- `src/player/core/StarfishPlayer.js`: adapter over WebOSPlayer; existing HTML OSD,
  Jellyfin session reporting and normal player remain in Litefin.
- `src/webos/StarfishSession.js`: service events/status, pause, resume, seek and
  audio switching with restart fallback. The service retains buffer/decoder state
  where the device supports native seeking.
- `src/webos/StarfishRouting.js`: opt-in routing for a single original movie/episode
  file (H.264/HEVC, MKV/MP4/M4V), plain HTTP Jellyfin original-file endpoint.
  Auto mode additionally requires P7 or ≥50 Mbps. Inputs the service refuses (video
  above 3840x2160 or 60 fps, H.264 above 1080p or 10-bit, Dolby Vision other than
  P5, P7, P8.1 and P8.4) use the normal Litefin selection at routing time. When the
  service still cannot start a file, or fails during playback, the normal player
  takes over at the same position; Playback Info then shows the normal player.
- `native/`: GPL-3.0-or-later service, copied from the working Phase4 Buffered
  source. FFmpeg demux/bitstream conversion, bounded separate A/V packet queues
  and feeder, thread-safe commands, Wayland surface export, firmware Starfish
  API, local audio conversion and Dolby Vision RPU conversion. No video re-encode.
  HDR10+ metadata is removed (LG TVs do not support it), E-AC-3 Atmos tracks are
  declared as Atmos, and pictures that are not 16:9 keep their shape.
- `phase3d-reference/`: exact source/header subset used by the native build and
  HTTP tests; original standalone Phase3D asynchronous HTTP/Range read-ahead and
  logging code. No standalone executable, assets, or companion launcher.
- `UsbPlayback.js`, `UsbOsdPlayer.js`: local USB browser and the Litefin OSD with
  implemented local controls, persistent resume and embedded audio track titles;
  server-only actions are intentionally hidden.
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
only the staging webOS identity to `org.litefin.starfish` (title Litefin Starfish),
builds the native service inside WSL, runs tests, builds the Normal webOS
frontend (for older Chromium; use `-Frontend modern` for Modern), and verifies
the final IPK. It does not install, push, or modify the
source checkout. No interactive WSL shell or HTTP server is required for
Jellyfin and USB viewing. The resulting IPK is under `webos-starfish/fixed/`.
**It replaces only an installed org.litefin.starfish app**; it does not replace
org.litefin.app, org.litefin.phase4 or org.litefin.starfishtest.
This review wrapper has not been executed with a Windows/ARM SDK in the
preparation environment.

Optional host checks (Linux / WSL, from repo root):
```sh
node --test tests/Phase4Starfish.test.js tests/Phase4Ui.test.js tests/Phase4Usb.test.js tests/StarfishAvailability.test.js tests/StarfishFallback.test.js
bash webos-starfish/native/tests/run-security-test.sh
bash webos-starfish/native/tests/run-track-metadata-test.sh
bash webos-starfish/native/tests/run-mock.sh
bash webos-starfish/native/tests/run-picture-test.sh
python3 webos-starfish/native/tests/run-usb-test.py
bash webos-starfish/native/tests/run-http-test.sh
python3 webos-starfish/native/tests/run-usb-resume-test.py
python3 webos-starfish/TEST-IPK.py
python3 webos-starfish/TEST-STAGING.py
```

## Separate experimental CI artifact

`.github/workflows/webos-starfish-experimental.yml` builds the Modern
frontend by default; manual runs may select Normal. It uses a pinned ARM32
soft-float GCC 12.2 SDK and the existing pinned FFmpeg build, stages the
experimental identity without editing ordinary source files, and verifies the
package. The SDK checksum is cross-referenced from
[sostk/cloudstream-webos-native](https://github.com/sostk/cloudstream-webos-native).
The workflow attaches exact Litefin/native sources, FFmpeg source and generated
configuration, vendored Rust crate sources, license notices and SHA256SUMS to the
review artifact. It does not publish a GitHub Release or modify existing release
workflows. The workflow itself still needs its first successful GitHub Actions
run and review of the resulting source/IPK artifacts.

## Tested vs. not yet tested

Earlier working Phase4 Buffered was tested on LG OLED77B1PVA, firmware
03.60.96: Dolby Vision playback, DTS to AC-3, native seeks, original OSD.
A user screenshot showed a source of 82,943 MiB / 103 Mbps; 93.9 Mbps video,
P7 → P8, DTS → AC-3 640 kbps 6 → 6, 2 native seeks / 0 restarts, 0 rebuffers
at the instant sampled. These are observations, not a universal performance
guarantee. Subsequent local Normal builds on the same TV (webOS 6.6.0) confirmed USB resume,
cold-launch OSD layout, embedded audio titles, playback from Jellyfin and USB,
and the separate experimental identity. The new app was allowed to call its
native service; the old phase4 app was denied by LS2. The exact rebased PR/CI
artifact, Modern frontend and other TV models still need device testing. Host
mocks do not exercise LG hardware or LS2 permissions.

## Explicit non-goals / review blockers

- P7 to P8.1 rewrites RPU metadata and drops the enhancement layer; full FEL
  reconstruction is not implemented. P8.1 and HDR handling still require device
  compatibility checks. DTS/TrueHD → AC-3 is lossy, not bitstream passthrough.
- Limited local OSD: implemented seek, audio selection, playback info,
  repeat-one and supported text subtitles; no Jellyfin-specific queue,
  syncplay, server quality, chapters or online services for USB. Other local
  subtitle formats, every remote mapping and firmware are not guaranteed.
- HTTP only, on any host name or IPv4 address; HTTPS servers use the normal
  Litefin player. The authentication token is sent
  in the Authorization header rather than the URL. The native HTTP reader
  rejects redirects and does not fall back to direct FFmpeg network access.
  Network transport is still unencrypted; do not use on untrusted networks.
  LS2 service access is restricted to the experimental app and its exact or
  numeric-suffixed runtime sender; cryptographic session IDs protect active
  playback commands. These controls and host tests are not a complete security
  audit. USB symlink/race risks and other firmware behavior need review.
- USB hotplug remains a known webOS jailer mount visibility issue. After physical
  removal and reinsertion the LG storage service can report the new volume while
  the native service sees a stale/empty mount. No root, remount, forced service
  restart or mount filtering workaround is included; the issue is tracked separately.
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
- Separate experimental CI only; no default release pipeline change. English and Russian new strings are
  supplied, other locales fall back to English. More localization and UI style
  cleanup are welcome before merging.

Native provenance: Litefin-Phase4-Buffered-source.zip, native
source files with subsequent security and USB fixes, and required Phase3D reference files (build/wrapper documentation
added separately). The web UI is from the subsequent Phase4 Buffered UI
patch, applied to upstream development; old companion launch code and already
merged changes are excluded.
