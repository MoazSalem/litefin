/**
 * ============================================================================
 * Litefin Tizen - Player Settings Manager
 * ============================================================================
 * Centralized settings manager for the Jellyfin Player integration.
 * Uses localStorage with 'player:' prefix for all settings.
 *
 * Settings are organized into categories:
 * - Audio: Channel configuration, codecs
 * - Video: Bitrate limits, preferred codecs
 * - Subtitles: Appearance, behavior, positioning
 * - Playback: Skip durations, auto-play behavior
 * ============================================================================
 */

import { logger } from './Logger.js';
import { storage } from './StorageService.js';
import { eventBus } from '../core/EventBus.js';
import { platformInfo } from './PlatformInfo.js';
import { state } from '../core/StateManager.js';

const log = logger.create('PlayerSettings');

/**
 * =========================================================================
 * Platform-Aware Recommended Video Player Backend
 * =========================================================================
 * Evaluates the active device platform and available browser/hardware features
 * to determine the optimal, native player backend:
 *  - Android (mobile / TV)  → 'exoplayer' (Media3 ExoPlayer)
 *  - Samsung Smart TV       → 'avplay'    (Tizen AVPlay native player)
 *  - LG Smart TV            → 'webos'     (webOS native media element)
 *  - Modern Web & Desktop   → 'movi'      (WebCodecs + WASM demuxer DirectPlay)
 *  - Fallback / Legacy Web  → 'html5'     (Standard HTML5 video player)
 * =========================================================================
 * @returns {'exoplayer'|'avplay'|'webos'|'movi'|'html5'}
 */
function getRecommendedPlayerBackend() {
    // Fall back safely if platformInfo is unavailable
    if (typeof platformInfo === 'undefined') return 'html5';
    // Samsung Tizen TV hardware platform
    if (platformInfo.isTizen) return 'avplay';
    // LG webOS TV hardware platform
    if (platformInfo.isWebOS) return 'webos';
    // Native Android / Google TV hardware platform (verify native bridge is present)
    if (platformInfo.isAndroid) {
        // Only recommend ExoPlayer if native bridge exists (e.g. not a generic mobile browser)
        const hasNativeBridge =
            typeof window !== 'undefined' &&
            Boolean(
                window.LitefinExoPlayer ||
                window.LitefinAndroid ||
                window.__TAURI_INTERNALS__?.invoke ||
                window.__TAURI__?.core?.invoke
            );
        if (hasNativeBridge || platformInfo._platform === 'android') {
            return 'exoplayer';
        }
    }
    // Modern Web browsers and Desktop shells supporting WebCodecs (excluded on TV builds)
    if (
        (platformInfo.isDesktop || platformInfo.isWeb) &&
        platformInfo.hasWebCodecsSupport &&
        !platformInfo.isTizen &&
        !platformInfo.isWebOS
    ) {
        return 'movi';
    }
    // Fallback standard HTML5 video player
    return 'html5';
}

/**
 * Default values for all player settings
 */
const DEFAULTS = {
    // =========================================================================
    // AUDIO SETTINGS
    // =========================================================================

    // -------------------------------------------------------------------------
    // MAXIMUM AUDIO CHANNELS (DIRECT PLAY LIMIT)
    // -------------------------------------------------------------------------
    // Governs the maximum audio channels allowed for native Direct Play (-1 = auto/all).
    // Audio tracks exceeding this channel count (e.g. 7.1 when capped at 5.1)
    // are rejected from Direct Play and routed to server transcoding or remuxing.
    // -------------------------------------------------------------------------
    allowedAudioChannels: -1,

    // -------------------------------------------------------------------------
    // TRANSCODING MAXIMUM AUDIO CHANNELS
    // -------------------------------------------------------------------------
    // Governs the maximum output channel count when the server transcodes audio.
    // Setting to -1 (auto) inherits from the allowedAudioChannels limit or device capability.
    // Setting to a discrete value (e.g. 6 for 5.1 or 2 for Stereo) forces transcoded
    // audio downmix independently of the Direct Play capability.
    // -------------------------------------------------------------------------
    transcodeMaxAudioChannels: -1,

    // Enable DTS passthrough (requires hardware support)
    enableDts: 'auto',

    // Enable TrueHD passthrough (requires hardware support)
    enableTrueHd: 'auto',

    // =========================================================================
    // PREFER DIRECT PLAY AUDIO TRACK (AUTO-SELECTION)
    // =========================================================================
    // When enabled (default: true), Litefin will inspect the media source audio
    // tracks prior to playback. If the default audio track specified by the
    // container or server requires transcoding (for example, TrueHD 7.1 or DTS
    // on a TV or soundbar that lacks native decoding or passthrough), Litefin
    // automatically selects the highest-fidelity natively playable track
    // (e.g. AC3, E-AC3, or AAC in the matching language) as the default track.
    // This eliminates unnecessary server CPU/GPU transcoding and preserves
    // DirectPlay across all backends (Tizen AVPlay, WebOS, and HTML5).
    // =========================================================================
    preferDirectPlayAudio: true,

    // =========================================================================
    // TUNNELED VIDEO PLAYBACK (Android ExoPlayer)
    // =========================================================================
    // Enables hardware audio/video synchronization tunneling in ExoPlayer.
    // Offloads A/V sync clock timing directly to the hardware video decoder/SoC.
    // Disabled by default to prevent black screens and audio hitching on devices
    // with buggy vendor tunneling HAL implementations (e.g. Amlogic / Mi Box).
    // Can be enabled on high-end hardware (e.g. Nvidia Shield TV).
    // =========================================================================
    enableTunneling: false,

    // =========================================================================
    // AUDIO OFFLOAD PLAYBACK (Android ExoPlayer)
    // =========================================================================
    // Routes audio playback directly to a dedicated hardware DSP/audio processor
    // in the Android device (AUDIO_OFFLOAD_MODE_ENABLED), reducing CPU power
    // consumption and preventing buffer under-runs during heavy decoding.
    // =========================================================================
    enableAudioOffload: true,

    // =========================================================================
    // AUTO REFRESH RATE MATCHING (Android TV / ExoPlayer)
    // =========================================================================
    // Automatically matches television / external HDMI display refresh rates
    // (e.g. 23.976Hz, 24Hz, 50Hz, 59.94Hz, 60Hz) to the active media frame rate.
    // Eliminates 3:2 pulldown judder and micro-stutter for cinematic smoothness.
    // =========================================================================
    autoRefreshRate: false,

    // -------------------------------------------------------------------------
    // EAC3 (E-AC3 / Dolby Digital Plus) FORCE STATE
    // -------------------------------------------------------------------------
    // On some platforms (WebOS, web browsers), the canPlayType / isTypeSupported
    // probe for EAC3 returns '' (unsupported) even when the hardware is capable.
    // This is a known bug — particularly on LG WebOS TVs where the Chromium build
    // reports no EAC3 support, yet the native media pipeline passes it through
    // eARC just fine.
    //
    // When this reports false:
    //   - EAC3 is excluded from the DirectPlay audio codec list (Jellyfin treats
    //     source EAC3 tracks as unsupported and forces an unnecessary transcode).
    //   - The transcode target codec check (WebProfile) rejects EAC3 even when
    //     the user has chosen it, silently falling back to AAC.
    //
    // 'auto'    — trust the hardware probe (default; may be wrong on some TVs)
    // 'enable'  — force EAC3 into the profile regardless of what the probe says
    // 'disable' — explicitly exclude EAC3 even if the probe says it is supported
    enableEac3: 'auto',
    enableMp2: 'auto',

    // -------------------------------------------------------------------------
    // PREFERRED TRANSCODE AUDIO CODEC
    // -------------------------------------------------------------------------
    // Controls which audio codec Jellyfin targets when it must transcode the
    // audio stream (e.g. DTS is not natively supported, so it transcodes to one
    // of these lossy surround formats).
    //
    // Valid values:
    //   'eac3'  — E-AC3 / Dolby Digital Plus: higher quality, ~640 kbps cap.
    //             Modern AVRs (HDMI 1.4+, eARC) handle this natively. Default.
    //   'ac3'   — AC3 / Dolby Digital: widest compatibility, capped at 640 kbps
    //             on the 5.1 layout. Best for older receivers.
    //   'aac'   — Advanced Audio Coding: stereo/multichannel, universal browser
    //   'auto'        — Auto (Prefer E-AC3): defaults to EAC3 if supported/allowed, fallback to AC3 then AAC.
    //   'prefer_ac3'  — Prefer AC3: uses AC3 first, with AAC fallback.
    //   'prefer_aac'  — Prefer AAC.
    //   'force_eac3'  — Force/Only E-AC3.
    //   'force_ac3'   — Force/Only AC3.
    //   'force_aac'   — Force/Only AAC.
    //   'force_mp3'   — Force/Only MP3.
    //
    // NOTE: This only affects HLS transcode output.DirectPlay/DirectStream paths
    // bypass this entirely — the source audio is copied as-is in those cases.
    transcodeAudioCodec: 'auto',

    // Allow FLAC audio in video containers (MKV, MP4, etc.) to DirectPlay.
    // Disabled by default: FLAC demuxing inside video containers causes a ~2s
    // A/V sync drift on Tizen hardware (the audio buffer diverges from the video
    // PTS). FLAC audio-only files (.flac containers) are NOT affected by this
    // setting — those always DirectPlay regardless.
    enableFlacInVideo: false,

    // Allow uncompressed PCM audio in video containers (MKV, MP4, etc.) to DirectPlay on Tizen.
    // Disabled by default: AVPlay hardware decoders fail or mute on raw uncompressed PCM
    // inside video containers on most Samsung TVs, requiring server transcoding to AAC/AC3.
    // Enable this setting to force PCM DirectPlay on models that support it.
    enablePcmInVideo: false,

    // Audio normalization mode ('Off', 'TrackGain', 'AlbumGain')
    audioNormalization: 'TrackGain',

    // Disable VBR audio encoding (force CBR)
    disableVbrAudio: false,

    // =========================================================================
    // VIDEO SETTINGS
    // =========================================================================

    // Max streaming bitrate for internet (120 Mbps default)
    maxBitrateInternet: 120000000,

    // Max streaming bitrate on home network (0 = unlimited)
    maxBitrateInNetwork: 0,

    // Preferred video codec ('', 'h265', 'vp9', 'av1')
    preferredVideoCodec: '',

    // =========================================================================
    // SUBTITLE SETTINGS
    // =========================================================================

    // Subtitle mode ('Default', 'Smart', 'OnlyForced', 'Always', 'None')
    subtitleMode: 'Default',

    // Remember tracks for session (automatically carry active audio and subtitle to next episode)
    rememberTracksForSession: true,

    // Prefer external subtitle tracks over internal ones
    preferExternalSubtitles: false,

    // Subtitle text size ('small', 'medium', 'large', 'larger', 'extralarge', 'custom')
    subtitleSize: 'medium',

    // Custom subtitle size value (used when subtitleSize is 'custom')
    subtitleSizeCustomValue: 5,

    // Subtitle font weight ('normal', 'bold', 'bolder')
    subtitleWeight: 'normal',

    // Subtitle drop shadow ('none', 'uniform', 'dropshadow', 'raised', 'depressed', 'border')
    // Subtitle shadow style (uniform, border, uniform_border, dropshadow, raised, depressed, none)
    subtitleDropShadow: 'uniform',

    // Drop shadow color
    subtitleDropShadowColor: '#000000',

    // Drop shadow opacity (0-100)
    subtitleDropShadowOpacity: 20,

    // Drop shadow blur radius (px)
    subtitleDropShadowBlur: 6,

    // Subtitle border width (px, used when subtitleDropShadow is 'border' or 'uniform_border')
    subtitleBorderWidth: 3,

    // Subtitle border opacity (0-100, used when subtitleDropShadow is 'border' or 'uniform_border')
    subtitleBorderOpacity: 100,

    // Custom subtitle font (empty = system default)
    subtitleFont: '',

    // Custom ASS subtitle font (empty = system default)
    // Separate setting for Anime/ASS content
    subtitleFontAss: '',

    // Override container fonts with the chosen ASS font (or system fallback)
    subtitleOverrideAssFonts: false,

    /* -------------------------------------------------------------------------
       ASS SUBTITLE RENDERING ENGINE
       -------------------------------------------------------------------------
       Determines which engine is used to parse and render styled ASS/SSA cues:
         'libass-wasm' — WASM-based libass port via SubtitlesOctopus. Extremely
                         accurate styling and drawing support. Default engine
                         when WebAssembly is supported (Chromium 57+).
         'libjass'    — DOM-based native JS renderer. High performance on older,
                         limited hardware without WebAssembly support
                         (e.g., Tizen 3.0/4.0 running Chrome 47/56, WebOS <= 4.0).
         'assjs'      — Lightweight DOM-based renderer (ass.js). Uses browser
                         native font fallback. Experimental on Tizen AVPlay.
       ------------------------------------------------------------------------- */
    assRenderer: platformInfo.hasWasmSupport ? 'libass-wasm' : 'libjass',

    // Enable extracting and loading fonts embedded in media containers
    subtitleAssLoadContainerFonts: true,

    // Drop all ASS animations (karaoke, \t, \move, fade, etc.) for performance
    subtitleAssDropAnimations: false,

    // Scale down the subtitle canvas to improve performance (1.0 = full res)
    subtitleAssPrescaleFactor: 0.8,

    // Global font scale multiplier for ASS subtitles
    subtitleFontScale: 1.0,

    // Outline thickness for ASS (baseline is 1.0)
    subtitleOutlineThickness: 1.0,

    // Shadow thickness for ASS (baseline is 1.0)
    subtitleShadowThickness: 1.0,

    // Vertical spacing offset for ASS (baseline is 0px)
    subtitleLineHeight: 0,

    // Letter spacing for ASS (baseline is 0.0)
    subtitleLetterSpacing: 0,

    // Vertical position offset for ASS (baseline is 0px)
    subtitleBottomOffset: 0,

    // Enable user-defined outline and shadow thickness overrides for ASS
    subtitleOverrideAssOutlineShadow: false,

    // Master toggle for ASS style modifications (font, outline, shadow, scaling, spacing).
    // When disabled, ASS subtitles render using their original embedded styles as-is.
    enableAssStyleModifications: false,

    // Force text-only rendering for ASS/SSA (disables libjass)
    disableAssStyling: false,

    /* -------------------------------------------------------------------------
       OVERRIDE EMBEDDED SUBTITLE COLORS
       -------------------------------------------------------------------------
       When enabled (default = true), all embedded and external subtitle colors
       (such as WebVTT <c.color...>, <c.yellow>, <font color=...>, and STYLE blocks)
       are overridden with the user's configured subtitle text color (SDR/HDR).
       When disabled (false), author-specified colors in the subtitle file are
       honored, falling back to the user's configured subtitle color when no
       color is specified.
       ------------------------------------------------------------------------- */
    subtitleOverrideColors: true,

    // Subtitle text color for SDR content
    subtitleTextColor: '#ffffff',

    /* -------------------------------------------------------------------------
       HDR SUBTITLE TEXT COLOR
       -------------------------------------------------------------------------
       Separate color configuration dedicated for HDR/Dolby Vision playback.
       Allows customizing subtitle text chromaticity independently under high-contrast
       high peak-luminance dynamic ranges.
       ------------------------------------------------------------------------- */
    subtitleTextColorHdr: '#ffffff',

    // Subtitle text opacity (0-100)
    // Used specifically when rendering subtitles over SDR content
    subtitleTextOpacity: 100,

    /* -------------------------------------------------------------------------
       HDR SUBTITLE TEXT OPACITY
       -------------------------------------------------------------------------
       Separate transparency setting (0-100) dedicated for HDR playback.
       This enables dialing down the blinding intensity of subtitles when the TV
       switches into high-brightness HDR/Dolby Vision video modes, without
       affecting the standard readability of subtitles in SDR content.
       ------------------------------------------------------------------------- */
    subtitleTextOpacityHdr: 100,

    /* -------------------------------------------------------------------------
       OSD HDR COLOR & BRIGHTNESS
       -------------------------------------------------------------------------
       Replaces bright white/light-grey OSD elements with a customizable color
       and per-range brightness level during HDR/Dolby Vision playback to
       prevent eye strain. Defaults to dark grey (#a9a9a9) at 100% for HDR10/HLG
       and 55% for Dolby Vision.
       ------------------------------------------------------------------------- */
    osdHdrColor: '#a9a9a9',
    osdHdrBrightness: 100,
    osdDoviBrightness: 55,

    // Subtitle background color
    subtitleTextBackground: 'transparent',

    // Subtitle background opacity (0-100)
    subtitleBackgroundOpacity: 100,

    // Vertical Position (-1 = top, -2 = bottom standard, etc. See SubtitleStyles.js)
    subtitleVerticalPosition: '-2',

    // Custom Vertical Position (0-100% from bottom, used when subtitleVerticalPosition is 'custom')
    subtitleVerticalPositionCustom: 10,

    /* -------------------------------------------------------------------------
     * DYNAMIC TEXT SUBTITLE SHIFTING
     * -------------------------------------------------------------------------
     * When enabled, text subtitles smoothly elevate above the playback controls
     * and seekbar whenever the OSD interface is brought on screen by remote or
     * pointer activity, preventing UI overlap with bottom controls.
     *
     * In dual-subtitle playback (primary at bottom, secondary at top), the
     * lower subtitle lifts upward while top and bottom text cues scale to a
     * compact presentation to preserve clear sightlines across the video.
     *
     * Graphic and ASS/SSA subtitles remain at their native authored coordinates.
     * ------------------------------------------------------------------------- */
    subtitleOsdDodging: true,

    /* -------------------------------------------------------------------------
     * OVERLAPPING SUBTITLES & SIGNS CONCURRENCY
     * -------------------------------------------------------------------------
     * When enabled (default = true), text subtitle formats (SRT, WebVTT, TTML)
     * display concurrent/overlapping dialogue lines simultaneously and render
     * top-positioned cues ({\an7}/{\an8}/{\an9} or WebVTT line: < 50%) into the
     * upper screen hemisphere rather than discarding dialogue lines under signs.
     *
     * When disabled (false), reverts to legacy single active cue playback mode.
     * ------------------------------------------------------------------------- */
    subtitleOverlappingCues: true,

    // PGS Subtitle Playback Mode ('client', 'burn', 'disable')
    // 'client' = Custom Web Worker rendering on the TV (Default)
    // 'burn' = Force server to transcode video and burn into frames
    // 'disable' = Completely hide/ignore PGS tracks
    pgsPlaybackMode: 'client',

    /* -------------------------------------------------------------------------
       PGS / IMAGE SUBTITLE OPACITY (SDR)
       -------------------------------------------------------------------------
       Transparency level (0-100) applied to graphic/PGS subtitles when
       playing standard dynamic range (SDR) content.
       ------------------------------------------------------------------------- */
    subtitlePgsOpacity: 100,

    /* -------------------------------------------------------------------------
       PGS / IMAGE SUBTITLE OPACITY (HDR)
       -------------------------------------------------------------------------
       Transparency level (0-100) applied to graphic/PGS subtitles when
       playing High Dynamic Range (HDR / Dolby Vision) media.
       Defaults to 80% to curb harsh peak panel luminance and reduce eye strain.
       ------------------------------------------------------------------------- */
    subtitlePgsOpacityHdr: 80,

    // =========================================================================
    // SECONDARY SUBTITLE SETTINGS
    // These override only position and size — all other styles (color, shadow, font)
    // are inherited from the primary subtitle settings above.
    // =========================================================================

    // Secondary subtitle text size (independent from primary)
    secondarySubtitleSize: 'medium',

    // Secondary subtitle vertical position mode
    // Defaults to 'custom' to allow exact percentage alignment
    secondarySubtitleVerticalPosition: 'custom',

    /* -------------------------------------------------------------------------
     * SECONDARY SUBTITLE ABSOLUTE VERTICAL POSITION (% FROM BOTTOM)
     * -------------------------------------------------------------------------
     * Anchored from the bottom of the viewport, matching primary subtitles.
     * Anchoring both primary and secondary tracks from the bottom ensures that
     * single-line and multi-line cues expand upward consistently, eliminating
     * awkward vertical gaps between the two language tracks when rendered
     * together near the bottom of the screen.
     *
     * Default: 80% from bottom (positions secondary cues in the upper screen
     * hemisphere, visually matching the standard top placement with safe clearance).
     * ------------------------------------------------------------------------- */
    secondarySubtitleVerticalPositionCustom: 80,

    // Burn-in subtitles mode ('', 'allcomplex', 'all')
    subtitleBurnIn: '',

    // =========================================================================
    // DEVICE PROFILE / COMPATIBILITY SETTINGS
    // =========================================================================

    // Enable HEVC/H.265 codec for direct play (safe to leave on for all Tizen 4+)
    enableHEVC: 'auto',

    // Enable AV1 codec (auto-gated by Tizen version ≥ 5.5 in DeviceProfile)
    enableAV1: 'auto',

    // Enable VP9 codec (auto-gated by Tizen version / panel resolution)
    enableVP9: 'auto',

    // Enable HDR10/HLG pass-through
    enableHDR: 'auto',

    // Enable Instant Playback (pre-fetches PlaybackInfo & item details in background)
    enablePrewarm: true,

    // -------------------------------------------------------------------------
    // PLAYER BACKEND SELECTION
    // -------------------------------------------------------------------------
    // Dynamically binds to the optimal native player backend for the detected platform:
    //  - Android TV/Mobile → 'exoplayer'
    //  - Samsung Tizen     → 'avplay'
    //  - LG webOS          → 'webos'
    //  - Web / Desktop     → 'movi' (WebCodecs) or 'html5' (standard browser)
    // Evaluated via getter so platform state is queried accurately at runtime
    // -------------------------------------------------------------------------
    get playerBackend() {
        return getRecommendedPlayerBackend();
    },

    /*
     * Interlaced Content Backend Fallback
     * ------------------------------------
     * When enabled and the active backend is AVPlay (Tizen native), the player
     * will automatically detect interlaced video streams (e.g. 1080i DVB broadcasts)
     * and transparently restart playback using the HTML5/Chromium backend instead.
     *
     * Why: Samsung's AVPlay HLS parser cannot handle interlaced H264 inside HLS TS
     * segments (throws PLAYER_ERROR_NOT_SUPPORTED_FORMAT). The HTML5 backend
     * (Chromium's software decoder) handles interlaced H264 natively and perfectly.
     *
     * Trade-off: Software decoding uses more CPU on the TV SoC vs AVPlay hardware
     * acceleration, but for standard 1080i broadcast content this is well within range.
     *
     * Default: true — best experience out of the box for Live TV users.
     */
    interlacedBackendFallback: true,

    // Enable Dolby Vision pass-through (auto-detected via avinfo API)
    enableDolbyVision: 'auto',

    // Enable DTS and TrueHD — see AUDIO SETTINGS above (enableDts, enableTrueHd)

    // Maximum resolution ('auto', '720p', '1080p', '2160p', '4320p')
    // 'auto' uses hardware detection via webapis
    maxResolution: 'auto',

    // Force all content to transcode (emergency/debug fallback)
    forceTranscode: false,

    // Force direct play behavior mode:
    // 'off'   - Standard automatic server profiling and playback
    // 'video' - Force direct play video codecs only (audio transcode allowed)
    // 'audio' - Force direct play audio codecs only (video transcode allowed)
    // 'all'   - Force direct play everything (strict direct play, no transcoding)
    forceDirectPlay: 'off',

    // -------------------------------------------------------------------------
    // DIRECTPLAY / REMUX FAILURE AUTO-TRANSCODE ESCALATION
    // -------------------------------------------------------------------------
    // When enabled, if DirectPlay or Remux fails during playback startup or mid-stream
    // (e.g., container demuxer error, I/O reset, or unsupported profile on hardware),
    // playback automatically escalates to server-side transcoding instead of halting
    // with a red error modal.
    //
    // Default: true
    autoTranscodeOnError: true,

    // -------------------------------------------------------------------------
    // MKV → MP4 REMUX
    // -------------------------------------------------------------------------
    // When enabled, MKV containers are stripped from the DirectPlay profile so
    // the server is forced to remux (DirectStream) them into MP4 instead of
    // serving the raw MKV byte-stream.  All video/audio streams are copied
    // losslessly — no re-encoding happens.  Useful on players or AVRs that
    // handle MP4 more reliably than raw Matroska over HTTP progressive download.
    //
    // Default: false (DirectPlay MKV as-is, server decides the container)
    remuxMkvToMp4: false,

    // -------------------------------------------------------------------------
    // fMP4 HLS CONTAINER PREFERENCES
    // -------------------------------------------------------------------------
    // When enabled, the device profile will advertise an fMP4 (ISOBMFF) HLS
    // transcoding profile in addition to (or instead of) the classic MPEG-TS
    // one. fMP4 unlocks HEVC and AV1 copy-stream remuxing over HLS, which
    // MPEG-TS cannot carry reliably on many TV platforms.
    //
    //   enableFmp4HlsContainer — Master switch. When false the fMP4 HLS profile
    //     is never advertised, regardless of the hardware version gate.
    //     Default: false — tests showed fMP4 does NOT activate Dolby Vision on
    //     WebOS; only MPEG-TS reliably triggers the DV pipeline. fMP4 is
    //     therefore opt-in rather than opt-out.
    //
    //   forceFmp4HlsContainer — When true, completely bypasses the hardware
    //     version gate (webosVersion >= 6) and promotes the fMP4 profile to be
    //     the PRIMARY HLS transcode. Only use this if you have confirmed your
    //     TV handles fMP4 HLS correctly and you don't need DV passthrough.
    //     Ignored when enableFmp4HlsContainer is false.
    //     Default: false.
    enableFmp4HlsContainer: false,
    forceFmp4HlsContainer: false,

    // =========================================================================
    // BUFFER SETTINGS
    // =========================================================================

    // Tizen
    tizenInitialBuffer: 6,
    tizenResumeBuffer: 4,
    tizenSegmentLength: 6,

    // WebOS
    webosStallRecovery: 8000,
    webosBufferGate: 10,
    webosSegmentLength: 6,

    // HTML5
    html5MaxBufferLength: 60,
    html5MaxMaxBufferLength: 120,
    html5SegmentLength: 2,

    // -------------------------------------------------------------------------
    // TARGET FORWARD BUFFER (DirectPlay + HLS)
    // -------------------------------------------------------------------------
    // Target forward buffer in seconds, shared by both playback paths:
    //  - HLS (_playWithHlsJs): derives maxBufferLength/maxMaxBufferLength from
    //    this value unless html5MaxBufferLength/html5MaxMaxBufferLength were
    //    explicitly configured (those keep taking precedence).
    //  - DirectPlay (WebOSPlayer._playNativeDirect): gates playback start until
    //    this much of the stream is buffered ahead (or a timeout elapses), then
    //    keeps warming the server-side cache this far ahead of currentTime via
    //    a sequential Range-request prefetch loop.
    // 0 disables the DirectPlay start-gate and prefetch entirely (today's
    // behavior). See SPEC-buffer.md.
    // -------------------------------------------------------------------------
    bufferSeconds: 30,

    // =========================================================================
    // PLAYBACK SETTINGS
    // =========================================================================

    /*
     * Trailer Playback Mode
     * -------------------------------------------------------------------------
     * Governs how remote and online trailers are streamed and displayed:
     *   - 'internal_proxy'  : Internal Player (New) - streams media through native player/proxy
     *   - 'internal_iframe' : Internal Player (Legacy Iframe) - embeds video in an overlay iframe
     *   - 'external'        : External App - opens native platform YouTube app or browser
     *
     * Defaults to 'internal_proxy' (New) on native TV platforms (Tizen and webOS)
     * for seamless TV remote control and hardware acceleration, while defaulting to
     * 'internal_iframe' (Legacy Iframe) on Web/Desktop browsers for maximum desktop
     * compatibility without requiring background proxy services.
     */
    trailerPlaybackMode: platformInfo.isTizen || platformInfo.isWebOS ? 'internal_proxy' : 'internal_iframe',

    /*
     * Await Tracks Before Playback
     * -------------------------------------------------------------------------
     * When enabled, the player page will hold the loading screen and defer
     * initiating hardware playback until all audio and subtitle track mapping
     * has fully completed. This ensures that the first rendered frame already
     * has the correct subtitle cues and audio channel mapped.
     *
     * Trade-off: Deferring playback adds a brief startup delay (especially
     * for remote external subtitles that need to be fetched/parsed over HTTP),
     * but prevents audio/subtitle flashing and out-of-sync presentation.
     *
     * Default: Enabled on Tizen (platformInfo.isTizen), disabled on Web and WebOS.
     */
    awaitTracksBeforePlayback: platformInfo.isTizen,

    // Auto-chain mode: when both local AND remote trailers exist and this is
    // true, the TrailerDialog selection screen is skipped entirely. Instead,
    // the local trailer plays immediately via the native player. When it ends
    // (or the user presses Next), the remote trailer player opens automatically.
    // Pressing Back at any point returns to the Details page cleanly.
    trailerAutoChain: false,

    // Enable background Node.js service (for Discovery and Proxy)
    enableBackgroundService: true,

    // Skip forward duration in milliseconds
    skipForwardLength: 10000,

    // Skip back duration in milliseconds (defaults to 10 seconds)
    skipBackLength: 10000,

    /*
     * Resume Rewind Offset (in milliseconds)
     * -------------------------------------------------------------------------
     * When resuming playback of an in-progress video, rewinds by this amount
     * (e.g. 5 seconds or 10 seconds) to provide context and refresh the viewer's
     * memory of the scene before picking up where they left off.
     * Set to 0 to disable rewind and resume at the exact recorded timestamp.
     * Default: 0 (disabled).
     */
    resumeRewindLength: 0,

    // Auto-play next episode when current finishes
    enableNextEpisodeAutoPlay: true,

    /*
     * -------------------------------------------------------------------------
     * MARK AS WATCHED COMPLETION THRESHOLD
     * -------------------------------------------------------------------------
     * Governs the playback percentage at which an item is marked as watched
     * (Played = true, PlayedToCompletion = true) when stopping or advancing.
     *
     * Options:
     *   - '80'     : 80% (Litefin Default) - Accommodates anime/TV show credits
     *                and ending sequences (EDs) without leaving items unplayed.
     *   - 'server' : Respect Server Setting - Dynamically queries and respects
     *                the Jellyfin server's configured MaxResumePct (default 90%).
     *   - '85'     : 85%
     *   - '90'     : 90%
     *   - '95'     : 95%
     *   - '100'    : 100% (Strict Completion only)
     *
     * Default: '80' (Litefin standard behavior).
     * -------------------------------------------------------------------------
     */
    watchedThreshold: '80',

    /* -------------------------------------------------------------------------
     * DYNAMIC EPISODE QUEUE WINDOW SIZE (PERFORMANCE)
     * -------------------------------------------------------------------------
     * Governs the number of preceding and succeeding episodes dynamically
     * retrieved into the player queue around the active episode.
     * Prevents loading hundreds or thousands of heavy episode metadata objects
     * into memory at once for long-running series (e.g. 1,000-episode shows).
     * Default: 50 (up to 50 previous and 50 next episodes = ~100 episode window).
     * ------------------------------------------------------------------------- */
    playQueueEpisodeLimit: 50,

    /**
     * =========================================================================
     * UP NEXT DIALOG TOGGLE
     * =========================================================================
     * Controls whether the interactive countdown card (Up Next dialog) is shown
     * near the end of an episode playthrough. When enabled, it allows the user
     * to manually advance early or hide the prompt.
     * =========================================================================
     */
    enableNextUpDialog: true,

    // Up Next dialog layout style ('normal', 'no_image', 'compact', 'button')
    nextUpDialogStyle: 'normal',

    // Up Next dialog scale multiplier (e.g. 0.75, 1.0, 1.25, 1.5)
    nextUpDialogScale: 1.0,

    // Up Next dialog trigger point mode ('default', 'time_fallback', 'seconds_20', 'seconds_30')
    nextUpTriggerMode: 'default',

    /**
     * =========================================================================
     * ENABLE REWATCHING IN NEXT UP
     * =========================================================================
     * Controls whether episodes already marked as watched/played are included
     * in Next Up queries (Home, Details, QuickPlay, and the companion plugin's
     * merged row). Mirrors Jellyfin Web's enableRewatchingInNextUp option.
     * =========================================================================
     */
    enableRewatchingInNextUp: true,

    // Show trickplay (sprite-sheet) thumbnail previews when scrubbing through videos.
    // Disable to skip all trickplay calculations and image fetches entirely.
    enableTrickplay: true,

    // Enable cinema mode (dim lights during playback)
    enableCinemaMode: false,

    // Time format for clock and playback ('12h', '24h', 'none')
    timeFormat: '12h',

    // Time source for clock and playback timeline calculations ('browser', 'os', 'server')
    timeSource: 'browser',

    // Timezone offset for server time sync ('auto' or minutes East of UTC as string, e.g. '120' for UTC+2)
    timeZoneOffset: 'auto',

    // Instant seek when OSD is hidden using directional arrows
    seekWithArrows: true,

    // Confirm before exiting the player to prevent accidental playback dismissal.
    // When enabled, pressing Back while controls are hidden (or activating exit)
    // presents a confirmation modal before stopping playback and leaving the player.
    confirmExitPlayer: false,

    // Remote timeline previews are applied only when OK is pressed.
    confirmSeekWithOK: false,

    /*
     * Pause Playback While Scrubbing Seek Bar
     * -------------------------------------------------------------------------
     * Temporarily pauses video/audio playback when the user starts scrubbing
     * or seeking on the timeline (via directional remote keys or dragging the
     * slider), and automatically resumes playback once seeking is confirmed
     * or finished (if playback was active before seeking began).
     *
     *   true  (default) — Pauses playback while scrubbing/seeking timeline.
     *   false           — Playback keeps playing uninterrupted during scrub.
     */
    pausePlaybackOnScrub: true,

    /*
     * Seek Speed Acceleration (Ramp Up)
     * -------------------------------------------------------------------------
     * When holding or repeating seek actions on the timeline, progressively
     * accelerate the seek speed multiplier (2x, 3x, 4x, 5x, 10x) based on elapsed
     * duration to allow rapid navigation across long media. When disabled,
     * seeking maintains a steady 1x skip pace regardless of duration.
     *
     *   true  (default) — Accelerates seek speed progressively (up to 10x).
     *   false           — Keeps a constant 1x seek speed without acceleration.
     */
    enableSeekAcceleration: true,

    /*
     * Reset Seek Speed on Direction Change
     * -------------------------------------------------------------------------
     * When scrubbing the timeline, seek speed accelerates progressively (up to 10x)
     * as directional inputs continue. Enabling this option resets the acceleration
     * multiplier back to 1x whenever the user reverses seek direction (e.g. overshoots
     * and taps the opposite arrow key), allowing fine-grained adjustments without
     * large jumps.
     *
     *   true  — Resets seek speed multiplier back to 1x on direction reversal.
     *   false (default) — Preserves current accelerated seek speed across direction changes.
     */
    resetSeekSpeedOnDirectionChange: false,

    /*
     * Remember Playback Speed
     * -------------------------------------------------------------------------
     * Whether the speed picked in the player is kept instead of resetting to 1x.
     * Speeds are stored on this device for each user.
     *
     *   'off'    (default) — Every video starts at 1x.
     *   'series'           — Each series keeps its own speed. Videos that are
     *                        not episodes start at 1x.
     *   'all'              — The last speed picked is used for every video.
     */
    rememberPlaybackSpeed: 'off',

    // Enable mouse/magic cursor support in the OSD (hover and click)
    // Enabled by default across all platforms whenever a pointer/mouse is active
    enableMagicCursor: true,

    // Show timestamp and trickplay images on hover with mouse
    enableHoverTrickplay: false,

    /*
     * OSD Focus Restore Mode
     * Controls where the remote cursor lands when the OSD is revealed
     * after having been auto-hidden.
     *
     *   'remember' — Stay on the last button the user was on (legacy behaviour).
     *   'timeout'  — If the OSD was hidden for ≥ 10 seconds, jump to Play/Pause;
     *                otherwise stay on the last button.
     *   'always'   — Always land on Play/Pause whenever the OSD re-appears,
     *                no matter how short the hide was.
     */
    osdFocusRestoreMode: 'always',

    /*
     * OK/Enter Wake-Up Behavior
     * -------------------------------------------------------------------------
     * Whether the OK/Enter press that reveals a hidden OSD only shows the
     * controls, instead of also running the action that holds focus at that
     * moment. Only affects that first wake-up press — once the controls are
     * visible, OK always runs the focused action regardless of this setting.
     *
     *   false (default) — Reveals the OSD AND runs the pre-parked focused
     *                     action, which is Play/Pause by default. This means
     *                     the very first OK press during playback pauses the
     *                     video.
     *   true            — Reveals the controls only. No action runs on that
     *                     first press; the user presses OK again once the
     *                     desired button holds focus. Prevents accidentally
     *                     pausing playback just to check the floating controls.
     */
    okShowOsdOnly: false,

    // Keep focus on subtitle offset menu (prevent auto-hide)
    keepFocusOnSubtitleOffset: true,

    /*
     * Hide Seekbar Progress & Time When Unfocused
     * -------------------------------------------------------------------------
     * Anti-spoiler & minimalist OSD presentation mode.
     * When set to true, the seekbar fill progress bar, thumb handle, and elapsed/remaining
     * time indicators are masked with opacity 0 whenever the seekbar does not have focus.
     * Navigating focus directly to the seekbar row (Row 2) restores visibility immediately.
     *
     * Note: This setting has no visual effect if osdFocusRestoreMode is set to 'seekbar',
     * since the seekbar immediately regains focus whenever the OSD is revealed.
     */
    osdHideUnfocusedProgress: false,

    // Time display mode ('total', 'remaining')
    osdTimeDisplayMode: 'total',

    /*
     * Hide the "Ends at" time from the player OSD
     * -------------------------------------------------------------------------
     * When enabled, the 'Ends at' indicator shown alongside the seek bar is
     * hidden entirely. Disabled by default so the estimated end time remains
     * visible to all users unless they opt out.
     *
     *   false (default) — Show the 'Ends at' time in the player OSD.
     *   true            — Hide the 'Ends at' time from the player OSD.
     */
    osdHideEndsAt: false,

    // =========================================================================
    // SEGMENT SKIP SETTINGS
    // Controls what happens when playback enters a detected media segment.
    // Requires the intro-skipper server plugin to function.
    //
    // Possible values (mirrors jellyfin-web's MediaSegmentAction enum):
    //   'None'       — Segment is ignored entirely. No button, no auto-skip.
    //   'AskToSkip'  — Show a skip button on-screen; user presses OK to skip.
    //   'Skip'       — Automatically seek past the segment end without any UI.
    // =========================================================================

    // Intro segment action (e.g. opening credits / title card)
    skipActionIntro: 'AskToSkip',

    // Credits/outro segment action (e.g. end-of-episode roll)
    skipActionOutro: 'AskToSkip',

    // Recap segment action (e.g. "previously on…")
    skipActionRecap: 'None',

    // Preview/next-episode teaser segment action
    skipActionPreview: 'None',

    // Segment data source preference ('both', 'server', 'chapters')
    //   'both'     — Merge Intro-Skipper server plugin & Chapter markers (default)
    //   'server'   — Only use Intro-Skipper server plugin
    //   'chapters' — Only use Chapter markers (disable server-reported segments)
    skipSegmentSource: 'both',

    // Show show/movie logo in OSD instead of text title
    osdShowLogo: false,

    // Hide production year from the OSD title
    osdHideYear: false,

    // Hide the show name (or logo) for episodes
    osdHideShowName: false,

    // Size of the show/movie logo in OSD ('small', 'medium', 'large')
    osdLogoSize: 'medium',

    // Background opacity of the track menus (0-100)
    osdTrackMenuBgOpacity: 85,

    // Background gradient opacity of the OSD (0-100)
    osdGradientOpacity: 75,

    // Position of playback control buttons relative to seek bar ('above', 'below')
    osdButtonsLocation: 'above',

    // Layout configuration of player OSD buttons ('left', 'centered', 'hidden')
    osdLayout: 'left',

    /*
     * Instantly Reveal OSD on Color Buttons in Stealth Mode
     * -------------------------------------------------------------------------
     * When stealth / anti-spoiler layout is active (osdLayout: 'hidden'),
     * pressing any colored remote button (Red, Green, Yellow, Blue) instantly
     * reveals the playback controls and seeks focus to Play/Pause, providing
     * an instant zero-delay alternative to the 2-second hold gesture.
     */
    osdColorButtonsReveal: true,

    // Toggle states for showing/hiding specific player buttons
    osdHideFavorite: true,
    osdHideInfo: true,

    /*
     * =========================================================================
     * BACK BUTTON VISIBILITY DEFAULT
     * =========================================================================
     * For native TV apps (Tizen / WebOS), we hide the OSD back button by default
     * (true) since physical remotes provide a dedicated hardware Back key.
     *
     * For desktop/mobile web browsers, we display the OSD back button by default
     * (false) to ensure users have a clear visual navigation path to return
     * =========================================================================
     */
    // OSD back button is visible on Web and Desktop pointer interfaces, hidden on TV remotes
    osdHideBackButton: !platformInfo.isWeb && !platformInfo.isDesktop,

    // Combine skip (seek, chapter, track) buttons into single buttons with multi-click actions
    osdCombineSkipButtons: false,

    // Enable screen lock button in the player overlay (next to play/pause)
    enableScreenLock: false
};

/**
 * Storage key prefix for all player settings
 */
const STORAGE_PREFIX = 'player:';

/**
 * Player Settings Manager
 * Provides get/set/reset functionality for all player-related preferences
 */
export const PlayerSettings = {
    /**
     * Get a setting value
     * @param {string} key - Setting key from DEFAULTS
     * @returns {*} Setting value or default
     */
    get(key) {
        if (!(key in DEFAULTS)) {
            log.warn(`Unknown setting: ${key}`);
            return undefined;
        }

        const stored = storage.getItem(STORAGE_PREFIX + key);
        if (stored === null) {
            // Dynamic resolution: if playerBackend has never been explicitly customized,
            // query the hardware platform directly instead of relying on a stale static fallback
            if (key === 'playerBackend') {
                return getRecommendedPlayerBackend();
            }

            // Legacy migration: if the user previously disabled the old boolean
            // osdHdrDarkerWhite toggle and has not chosen an osdHdrColor yet,
            // default to white (#ffffff) so their preference is preserved.
            if (key === 'osdHdrColor' && storage.getItem(STORAGE_PREFIX + 'osdHdrDarkerWhite') === 'false') {
                return '#ffffff';
            }

            return DEFAULTS[key];
        }

        // Parse based on default type
        const defaultValue = DEFAULTS[key];
        if (typeof defaultValue === 'boolean') {
            return stored === 'true';
        } else if (typeof defaultValue === 'number') {
            return Number(stored);
        }
        // Legacy migration for compatibility settings converted from boolean to auto/enable/disable string
        if (
            key === 'enableHEVC' ||
            key === 'enableAV1' ||
            key === 'enableVP9' ||
            key === 'enableHDR' ||
            key === 'enableDolbyVision' ||
            key === 'enableDts' ||
            key === 'enableTrueHd' ||
            key === 'enableMp2'
        ) {
            if (stored === 'true') return 'enable';
            if (stored === 'false') return 'disable';
        }

        // =====================================================================
        // FORCE DIRECT PLAY GRANULAR SELECTION & BACKWARD COMPATIBILITY
        // =====================================================================
        // Retain existing user preference values without altering saved state.
        // Legacy boolean 'true' values automatically resolve to 'all' so users
        // who previously had the feature enabled continue to force direct play
        // for all codecs and containers seamlessly.
        // =====================================================================
        if (key === 'forceDirectPlay') {
            // Check for previous boolean true or current 'all' configuration
            if (stored === 'true' || stored === true || stored === 'all') {
                return 'all';
            }
            // Check for explicit video-only force direct play
            if (stored === 'video') {
                return 'video';
            }
            // Check for explicit audio-only force direct play
            if (stored === 'audio') {
                return 'audio';
            }
            // Default inactive state
            return 'off';
        }

        // =====================================================================
        // ASS RENDERER HARDWARE CAPABILITY FALLBACK
        // =====================================================================
        // If libass-wasm was previously stored or selected, but the current
        // device lacks WebAssembly execution capability (e.g. running on legacy
        // Chromium < 57 engines such as Tizen 3.0/4.0 or WebOS <= 4.0),
        // automatically fallback to libjass DOM rendering to prevent player crash.
        // =====================================================================
        if (key === 'assRenderer' && stored === 'libass-wasm' && !platformInfo.hasWasmSupport) {
            log.info(
                'Stored assRenderer is libass-wasm, but device lacks WebAssembly support; falling back to libjass'
            );
            return 'libjass';
        }

        // =====================================================================
        // PLAYER BACKEND HARDWARE CAPABILITY RESOLUTION & AUTO RE-SELECTION
        // =====================================================================
        // If the user had previously selected or stored 'auto', immediately
        // re-select and migrate their preference to the platform's recommended backend.
        // Also saves the migrated preference to storage so 'auto' is purged.
        // If 'movi' was saved but the device lacks WebCodecs, falls back to 'html5'.
        // =====================================================================
        if (key === 'playerBackend') {
            // Determine platform recommended backend dynamically
            const recommended = getRecommendedPlayerBackend();
            // Automatically re-select and persist if previously set to 'auto' or unconfigured
            if (stored === 'auto' || !stored) {
                log.info(`Migrating legacy 'auto' playerBackend preference to recommended backend: ${recommended}`);
                storage.setItem(STORAGE_PREFIX + key, recommended);
                return recommended;
            }
            // Fall back to html5 if movi is persisted but WebCodecs is unsupported or on TV builds
            if (
                stored === 'movi' &&
                (!platformInfo.hasWebCodecsSupport || platformInfo.isTizen || platformInfo.isWebOS)
            ) {
                log.warn(
                    'Stored playerBackend is movi, but not supported or included in this build; falling back to html5'
                );
                return 'html5';
            }
            // Fall back to html5 if exoplayer is persisted but native Android bridge is missing
            const hasExoBridge =
                typeof window !== 'undefined' &&
                Boolean(
                    window.LitefinExoPlayer ||
                    window.LitefinAndroid ||
                    window.__TAURI_INTERNALS__?.invoke ||
                    window.__TAURI__?.core?.invoke
                );
            if (stored === 'exoplayer' && !hasExoBridge && !platformInfo.isAndroid) {
                log.warn(
                    'Stored playerBackend is exoplayer, but native Android bridge is missing; falling back to html5'
                );
                return 'html5';
            }
        }

        return stored;
    },

    /**
     * Set a setting value
     * @param {string} key - Setting key
     * @param {*} value - Value to store
     */
    set(key, value) {
        if (!(key in DEFAULTS)) {
            log.warn(`Unknown setting: ${key}`);
            return;
        }

        // Normalize forceDirectPlay values to ensure consistent storage strings
        let normalizedValue = value;
        if (key === 'forceDirectPlay') {
            // Map legacy boolean true or explicit 'all' to canonical 'all'
            if (value === true || value === 'true' || value === 'all') {
                normalizedValue = 'all';
            } else if (value === 'video') {
                // Video codecs direct play only
                normalizedValue = 'video';
            } else if (value === 'audio') {
                // Audio codecs direct play only
                normalizedValue = 'audio';
            } else {
                // Disabled / Off
                normalizedValue = 'off';
            }
        }

        storage.setItem(STORAGE_PREFIX + key, String(normalizedValue));
        log.debug(`Saved ${key}: ${normalizedValue}`);

        // Notify subscribers that a setting has changed
        eventBus.emit(`pref:${key}`, normalizedValue);
    },

    /**
     * Check whether a setting has an explicit stored value, as opposed to
     * currently resolving to its baked-in default. Used where a newer
     * derived default (e.g. bufferSeconds feeding the HLS buffer config)
     * must defer to an already-configured explicit override.
     * @param {string} key - Setting key from DEFAULTS
     * @returns {boolean}
     */
    isSet(key) {
        return storage.getItem(STORAGE_PREFIX + key) !== null;
    },

    /**
     * Get all settings as an object
     * @returns {Object} All settings with current values
     */
    getAll() {
        const result = {};
        for (const key of Object.keys(DEFAULTS)) {
            result[key] = this.get(key);
        }
        return result;
    },

    /**
     * Reset a specific setting to default
     * @param {string} key - Setting key
     */
    reset(key) {
        if (key in DEFAULTS) {
            storage.removeItem(STORAGE_PREFIX + key);
        }
    },

    /**
     * Reset all settings to defaults
     */
    resetAll() {
        for (const key of Object.keys(DEFAULTS)) {
            storage.removeItem(STORAGE_PREFIX + key);
        }
        log.info('All settings reset to defaults');
    },

    /**
     * Get default values (for reference in UI)
     */
    getDefaults() {
        return { ...DEFAULTS };
    },

    /**
     * Calculate adjusted resume position in ticks, applying the configured rewind offset.
     *
     * In-progress playback sessions store the exact pause position in 100-nanosecond ticks.
     * When resuming, users often benefit from reviewing a brief window (e.g., 5s or 10s)
     * prior to the pause point to remember the scene context without missing anything.
     *
     * @param {number} positionTicks - The raw recorded playback position in 100-ns ticks
     * @returns {number} The rewind-adjusted position in ticks (guaranteed >= 0)
     */
    getAdjustedResumePositionTicks(positionTicks) {
        // Guard against missing, invalid, or non-positive playback positions
        if (!positionTicks || typeof positionTicks !== 'number' || positionTicks <= 0) {
            return 0;
        }

        // Retrieve configured rewind offset (stored in milliseconds, 0 = disabled)
        const rewindLengthMs = this.get('resumeRewindLength') || 0;
        if (!rewindLengthMs || rewindLengthMs <= 0) {
            return positionTicks;
        }

        // Convert milliseconds to Jellyfin 100-ns ticks:
        // 1 second = 1,000 milliseconds = 10,000,000 ticks.
        // Therefore, 1 millisecond = 10,000 ticks.
        const rewindTicks = rewindLengthMs * 10000;

        // Subtract rewind offset while strictly clamping to 0 (cannot rewind before start of media)
        const adjustedTicks = Math.max(0, positionTicks - rewindTicks);

        log.debug(
            `[ResumeRewind] Applied offset of ${rewindLengthMs}ms (${rewindTicks} ticks): ` +
                `raw=${positionTicks} -> adjusted=${adjustedTicks}`
        );

        return adjustedTicks;
    },

    /**
     * Storage key for a remembered playback speed, or null when the
     * rememberPlaybackSpeed setting does not cover this item.
     * @private
     * @param {Object} item - Jellyfin item (SeriesId is used in 'series' mode)
     * @param {string} userId - Current user ID
     * @returns {string|null} Storage key, or null when no speed should be kept
     */
    _speedKey(item, userId) {
        if (!userId) return null;
        const mode = this.get('rememberPlaybackSpeed');
        if (mode === 'all') return `${STORAGE_PREFIX}speed:${userId}:all`;
        if (mode === 'series' && item?.SeriesId) return `${STORAGE_PREFIX}speed:${userId}:${item.SeriesId}`;
        return null;
    },

    /**
     * Playback speed to start an item at, from the rememberPlaybackSpeed setting.
     * @param {Object} item - Jellyfin item about to play
     * @param {string} userId - Current user ID
     * @returns {number} Remembered speed, or 1 when none applies
     */
    getRememberedSpeed(item, userId) {
        const key = this._speedKey(item, userId);
        const speed = key ? parseFloat(storage.getItem(key)) : NaN;
        return Number.isFinite(speed) && speed > 0 ? speed : 1;
    },

    /**
     * Save a speed the user picked so later playback starts at it.
     * Does nothing when the rememberPlaybackSpeed setting does not cover the item.
     * @param {Object} item - Jellyfin item playing
     * @param {string} userId - Current user ID
     * @param {number} speed - Picked speed
     */
    rememberSpeed(item, userId, speed) {
        const key = this._speedKey(item, userId);
        if (!key) return;
        if (speed === 1) storage.removeItem(key);
        else storage.setItem(key, String(speed));
    },

    /**
     * Resolves the configured mark as watched completion threshold as a decimal fraction (0.0 to 1.0).
     *
     * Evaluates the user preference configured in playback settings:
     *   - '80'     : 0.80 (Default - accommodates anime/TV closing credits and ED sequences)
     *   - '85'     : 0.85
     *   - '90'     : 0.90
     *   - '95'     : 0.95
     *   - '100'    : 1.00 (Strict completion only)
     *   - 'server' : Respects the host server's MaxResumePct setting (falls back to 0.90)
     *
     * @returns {number} Fractional value between 0.50 and 1.00
     */
    getWatchedThresholdFraction() {
        // Retrieve the stored configuration key or fallback to Litefin default of 80%
        const mode = this.get('watchedThreshold') || '80';

        // Respect host Jellyfin server MaxResumePct configuration when requested
        if (mode === 'server') {
            // Check persistent storage first, followed by reactive global application state
            const serverMaxPct = storage.getItem('server:maxResumePct') || (state && state.get('server:maxResumePct'));

            // Check if serverMaxPct is already stored as a valid numeric percentage
            if (typeof serverMaxPct === 'number' && serverMaxPct > 0 && serverMaxPct <= 100) {
                return serverMaxPct / 100;
            }

            // Attempt parsing string representation of the integer percentage
            const parsed = parseInt(serverMaxPct, 10);
            if (!isNaN(parsed) && parsed > 0 && parsed <= 100) {
                return parsed / 100;
            }

            // Fallback to Jellyfin server standard factory default threshold of 90%
            return 0.9;
        }

        // Parse explicit percentage options (e.g. '80', '85', '90', '95', '100')
        const pct = parseInt(mode, 10);
        if (!isNaN(pct) && pct >= 50 && pct <= 100) {
            return pct / 100;
        }

        // Standard Litefin default threshold (80%)
        return 0.8;
    },

    /** Expose platform recommended backend resolver directly */
    getRecommendedBackend: getRecommendedPlayerBackend
};

export default PlayerSettings;
