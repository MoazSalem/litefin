# Third-party notices

| Component | Where | Licence | How it is used |
|---|---|---|---|
| [webosbrew/SDL-webOS](https://github.com/webosbrew/SDL-webOS) `release-2.30.12-webos.6` | fetched at build time by `cmake/SdlWebOS.cmake`; shipped as `lib/libSDL2-2.0.so.0` in webOS packages; licence text `third_party/licenses/SDL2-zlib.txt` (packages: `licenses/SDL2-zlib.txt`) | zlib | Window, input, GL context, app registration. **Modified:** the kit applies `cmake/patches/sdl-webos-relaunch-message.patch` (keeps relaunch parameters; marked in the code as a kit addition) |
| [PlxNative](https://github.com/GLinnik21/plx-native) © 2026 Gleb Linnik | `tools/mkipk.py` (derived from `ci/mkipk.py`), `tools/check-package.py` (modelled on `ci/check-package.py`, `ci/check-packaged-elf.py`); design of `logging` `open_log_file` and `platform` paths | GPL-3.0-or-later | Packaging and checks; attribution kept in file headers |
| webosbrew firmware symbol inventory ([dev-toolbox-cli](https://github.com/webosbrew/dev-toolbox-cli)) | read locally by `tools/fw-check.py`, `tools/fw-lib-matrix.py`; **not redistributed** | Apache-2.0 (tools); data describes LG firmware | Offline loadability checks |
| [stb](https://github.com/nothings/stb) commit `2c980bb59875b0d32144a71867fbdebb2f77cd20`: stb_truetype v1.26, stb_image v2.30, stb_image_write v1.16, stb_vorbis v1.22 (`stb_vorbis.c` sha256 `4c7cb2ff1f7011e9d67950446b7eb9ca044f2e464d76bfbb0b84dd2e23e65636`) | `third_party/stb/` (+ `LICENSE`) | MIT or public domain (choice) | Glyph rasterisation (`render/`), PNG, JPEG, GIF and BMP decoding (`image/`), Ogg Vorbis decoding (`audio/`), test image generation (tests only) |
| [Atkinson Hyperlegible](https://brailleinstitute.org/freefont) Regular and Bold, © 2020 Braille Institute of America; from google/fonts commit `bd8f81ddb5c74d5c8897b36ad88b440266245103` | `assets/fonts/` (+ `OFL.txt`), shipped in packages under `fonts/` | SIL Open Font License 1.1 | UI text |
| [nlohmann/json](https://github.com/nlohmann/json) v3.11.3 (`json.hpp` sha256 `9bea4c8066ef4a1c206b2be5a36302f8926f7fdc6087af5d20b417d0cf103ea6`) | `third_party/nlohmann/` (+ `LICENSE.MIT`) | MIT | JSON for DB8 calls and tests |
| [nayuki/QR-Code-generator](https://github.com/nayuki/QR-Code-generator) v1.8.0 C++ (`qrcodegen.cpp` sha256 `1f3b3fcdac6954c32cf583ccd02ec9b5901f756a38c461acedc70be4a77d3757`, `qrcodegen.hpp` sha256 `b779c3b156cf7a57ce789d6fee4fc991ccc2913774d26c909d22bb8f26b2a793`) | `third_party/qrcodegen/` (+ `LICENSE.MIT`), compiled into `wnk_ui` (packages: `licenses/qrcodegen-MIT.txt`) | MIT | QR code encoding for `ui::QrCode` |
| [memononen/nanosvg](https://github.com/memononen/nanosvg) commit `239e102ec2c691f2902e20ace2ed36ee4a35cfe6` (`nanosvg.h` sha256 `e34fd5d084be106cea972d19ce5d27fd96d17ba89f8d06bdceee058420c8b2b0`, `nanosvgrast.h` sha256 `79a9c5f4db19debf9f3a648a1589e96d92854f245a5cb4f3d823f263785234d8`), unmodified, same as PlxNative's | `third_party/nanosvg/` (+ `LICENSE.txt`), compiled into `wnk_image` (packages: `licenses/nanosvg-zlib.txt`) | zlib | SVG parsing and rasterisation |
| [libwebp](https://chromium.googlesource.com/webm/libwebp) 1.4.0 (release tarball sha256 `61f873ec69e3be1b99535634340d5bde750b2e4447caa1db9f61be3fd49ab1e5`) | fetched at build time by `cmake/LibWebp.cmake`; decoder and demuxer linked statically into `wnk_image`; licence and patent grant `third_party/licenses/libwebp-*.txt` (packages: `licenses/libwebp-BSD-3-Clause.txt`, `licenses/libwebp-PATENTS.txt`) | BSD-3-Clause + patent grant | WebP decoding |
| [curl](https://curl.se) 7.87.0 headers (tag `curl-7_87_0`; `curl.h` identical to the NDK's) | `third_party/curl/include/curl/` (+ `COPYING`) | curl licence (MIT/X-style) | Types and constants for libcurl, which is loaded from the device at runtime and not redistributed |
| [FFmpeg](https://ffmpeg.org) 9.0 (`ffmpeg-9.0.tar.xz` sha256 `7f607a00dd0d28a729d5a4811205812eef01cf6ef6155025febb6f36a9062d52`) | built by `tools/build-ffmpeg.sh` (LGPL configuration: no `--enable-gpl`/`--enable-nonfree`); shipped in packages that use media as `lib/libavformat-wnk.so.63`, `lib/libavcodec-wnk.so.63`, `lib/libavutil-wnk.so.61`, `lib/libswresample-wnk.so.7`; licence text `third_party/licenses/LGPL-2.1.txt` (packages: `licenses/FFmpeg-LGPL-2.1.txt`, with the tarball and checksum in `licenses/SOURCE.txt`) | LGPL-2.1-or-later | Demuxing, Annex-B conversion, audio decoding, resampling, AC-3 encoding, subtitle decoding, CENC decryption. Shared libraries so they can be replaced; whoever distributes a package must also offer that exact source tarball |
| PlxNative `ci/build-ffmpeg.sh` | design of `tools/build-ffmpeg.sh` (bundling rationale, suffix, prefix, polyfill exclusion, component approach) | GPL-3.0-or-later | Build tooling; credited in the script header |
| PlxNative `src/starfish.c`, `rust-modules/media/src/player/engine.rs`, `rust-modules/media/src/player/vp9_hdr.rs`, `rust-modules/media/src/ff.rs` | `media/src/starfish_backend.cpp` (mangled StarfishMediaAPIs entry points, in-place object, sret Feed reply and its copy-on-write variant, BUFFERSTREAM payload, exported-window binding, frame-rate envelope, video-info HDR10 rewrite, the public Seek and its timeline, the PCM pcmInfo node, its rate table and the PCM lead by audio stack and sound output, in-app playback speed), `media/src/dovi.cpp` (Profile 7 -> 8.1 on the feed path), `media/src/time_stretch.cpp` (WSOLA, after speed_audio.rs) | GPL-3.0-or-later | Media backend; credited in the file headers |
| [Kodi](https://github.com/xbmc/xbmc) (Team Kodi) `xbmc/cores/VideoPlayer/MediaPipelineWebOS.cpp`, `xbmc/platform/linux/WebOSTVPlatformConfig.cpp`, master `fe8292d` | `media/src/starfish_backend.cpp` (setHdrInfo payload and its pre-webOS-5 key names, ac3PlusInfo, VP9/AV1 codec names, getMaxVideoResolution envelope, ACB video plane, event renumbering before webOS 5), `media/src/device_caps.cpp` (getARCState and edidType reads); no code copied | GPL-2.0-or-later | Media backend and audio output detection; credited in the file headers |
| [quietvoid/dovi_tool](https://github.com/quietvoid/dovi_tool) `dolby_vision` crate 3.4.0 (libdovi, C API) © 2026 quietvoid, and the 23 crates it links (`third_party/licenses/libdovi-crates.txt`, generated by `tools/libdovi-licences.py`) | `third_party/libdovi/` (pinned wrapper crate, built by `cmake/LibDovi.cmake`), statically linked into `wnk_media`; `third_party/libdovi/include/wnk_dovi.h` declares six functions; `tests/fixtures/dovi/*.bin` (dovi_tool test RPUs) | MIT (crates: MIT, Apache-2.0, Zlib or Unlicense; used under MIT where offered) | Dolby Vision Profile 7 -> 8.1 RPU rewrite; packages: `licenses/libdovi-crates.txt` |
| [libass](https://github.com/libass/libass) 0.17.5 (sha256 `2dca25c0e0c837ddf00b52011b3f82cac1e4ddd3ad018227806b0c2288864acc`) | fetched at build time by `cmake/LibAss.cmake` (versions, checksums and options as PlxNative's `ci/build-libass.py`); linked statically into `wnk_media_ui` | ISC | Styled ASS/SSA subtitles; packages: `licenses/libass-ISC.txt` |
| [FreeType](https://freetype.org) 2.15.0 (sha256 `93cd47eb719c325107f2d3cf087d06299e944c3b48a40b55537302304dea1dd5`) | as libass | FTL (its gzip module Zlib, parts Old MIT) | Font loading for libass; packages: `licenses/libass-FreeType-LICENSE.txt`, `licenses/libass-FreeType-FTL.txt` |
| [FriBidi](https://github.com/fribidi/fribidi) 1.0.17 (sha256 `6949dcde27d41cebad1fd741fcafc36d55a1020d2d872d4a6eb3914caabbada2`) | as libass; static, the kit's source is offered (GPL-3.0-or-later), which meets the LGPL's relinking terms | LGPL-2.1-or-later | Bidirectional text for libass; packages: `licenses/libass-FriBidi-LGPL-2.1.txt` |
| [HarfBuzz](https://harfbuzz.github.io) 15.0.0 (sha256 `968536e9abd782f07f7954044c0c4020199fcdd39b41d221ec42d2a3be4a44df`) | as libass | MIT ("Old MIT") | Text shaping for libass; packages: `licenses/libass-HarfBuzz-MIT.txt` |
| [libunibreak](https://github.com/adah1972/libunibreak) 8.0 (sha256 `9c4fad6e517338a098373acc9f35579ae2c325e6446666fb9ac2666ba15ceba4`) | as libass | Zlib | Unicode line breaking for libass; packages: `licenses/libass-libunibreak-Zlib.txt` |
| GNU GPL v3 text | `LICENSE` | — | Licence of this kit |

LG firmware libraries (EGL/GLES, Wayland, libhelpers, NDL, Starfish, …) are resolved on the TV at
runtime and are never redistributed. The NDK sysroot copies are used only for linking.

Every webOS package carries these licence texts in `licenses/`, with `licenses/SOURCE.txt` naming
where the corresponding source is published (`SOURCE_URL` / `WNK_SOURCE_URL` in
`cmake/WebOSPackage.cmake`).

## Design references (no code copied)

Behaviour and protocols learned from these projects are reimplemented and credited in the file
headers; nothing of their code is in the kit.

| Project | Licence | What was learned | Where |
|---|---|---|---|
| PlxNative `rust-modules/platform/src/keymanager.rs` | GPL-3.0-or-later | keymanager3 protocol and no-downgrade policy | `storage/src/secret.cpp` |
| [mariotaku/commons-c](https://github.com/mariotaku/commons-c) `platform/webos/luna-sync` | MIT | synchronous Luna calls through libhelpers | `platform/src/luna.cpp` |
| commons-c `ExternalSDL2BackportForWebOS.cmake`, SDL-webOS CI | MIT, zlib | SDL-webOS configure flags | `cmake/SdlWebOS.cmake` |
| [moonlight-tv](https://github.com/mariotaku/moonlight-tv), lgnome, punktfunk client-webos, ss4s | GPL-3.0, MIT, MIT/Apache-2.0, LGPL-3.0 | platform facts (SDL hints, paths, NDL behaviour, SIGPIPE; client-webos: the media-role probe in `platform/src/media_role.cpp`, the deferred NDL quit) | comments where used |


Phase 1G wire interface declarations reference LG Electronics webos-foreign protocol, Apache-2.0: https://github.com/webosose/webos-wayland-extensions/blob/master/protocol/webos-foreign.xml . Only the v1 own-surface export method and its event are used. The runtime libwayland-client is not redistributed.

Phase 1H additionally uses the v1 set_exported_window request on its own surface and reuses the Phase 1E synthetic clip and Starfish ABI implementation.

## Phase4 Buffered

The standalone Phase3D GPL-3.0-or-later PlaybackController queue/reader algorithm
is adapted in src/packet_buffer.c and src/feed_probe.c. The original
phase3d-reference/net/src/http_stream.cpp, http.cpp, curl_transport.cpp,
curl_api.cpp, async/src/async.cpp and logging/src/log.cpp are compiled without
modifications. The matching original headers and curl 7.87.0 COPYING are in
phase3d-reference; the system libcurl is resolved dynamically and not shipped.
The source ZIP contains the corresponding integration and reference sources.
The ARM FFmpeg shared libraries are built from the same existing LGPL source
configuration; distributors must make that exact FFmpeg source available.
