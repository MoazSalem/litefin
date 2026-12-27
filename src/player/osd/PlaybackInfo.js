import BaseMenu from './BaseMenu.js';
import { osdIcons } from '../../utils/Icons.js';
import { MediaHelper } from '../core/MediaHelper.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { i18n } from '../../utils/i18n.js';
import { platformInfo } from '../../utils/PlatformInfo.js';

/**
 * PlaybackInfo
 * 
 * Displays technical details about the current media playback.
 * Renders an overlay containing:
 * - Player source type (DirectPlay, Transcoding, etc.).
 * - Video/Audio stream details (Codec, Bitrate, Resolution).
 * - Original media container info.
 * - Dropped frames and player dimensions.
 */
export default class PlaybackInfo extends BaseMenu {
    constructor(osdController) {
        super(osdController);
        this.isModal = false; // Persistent widget
    }

    toggle(show) {
        if (show) {
            this.isVisible = true;

            // Render if missing
            if (!this.$el) {
                this.render();
            }

            this.$el.classList.add('visible');
            if (platformInfo.isWebOS) {
                const content = this.$el.querySelector('#playbackInfoContent');
                if (content) content.scrollTop = 0;
            }
            
            // Force update to ensure fresh data
            this.update();
            
            this.ignoreInputUntil = Date.now() + 300; // Debounce input to prevent immediate close on open
        } else {
            this.isVisible = false;
            if (this.$el) {
                this.$el.classList.remove('visible');
            }
        }
    }

    render() {
        // ====================================================================
        // Close Icon Mapping
        // ====================================================================
        // We reference the unified close icon directly.
        const closeIcon = osdIcons.close;
        const html = `
            <div id="osdPlaybackInfoOverlay" class="playback-info-overlay">
                <div class="playback-info-header">
                    <span class="playback-info-title">${i18n.t('LabelPlaybackInfo')}</span>
                    ${platformInfo.isWebOS ? '<span class="playback-info-scroll" hidden>↑ ↓</span>' : ''}
                    <button class="playback-info-close" data-action="closePlaybackInfo" tabindex="0">${closeIcon}</button>
                </div>
                <div class="playback-info-content" id="playbackInfoContent">
                    <!-- Sections will be rendered here -->
                </div>
            </div>
        `;
        
        const overlays = this.osd._osdEl.querySelector('.osd-overlays');
        if (overlays) {
            const temp = document.createElement('div');
            temp.innerHTML = html;
            this.$el = temp.firstElementChild;
            overlays.appendChild(this.$el);

            // Bind close button
            this.$el.querySelector('.playback-info-close').addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.osd.togglePlaybackInfo(false);
            });
        }

        // Auto-update on relevant player events
        this._onPlayerUpdate = () => {
             if (this.isVisible) this.update();
        };

        if (this.player) {
            this.player.on('playbackstart', this._onPlayerUpdate);
            this.player.on('mediastreamschange', this._onPlayerUpdate);
            this.player.on('timeupdate', this._onNativeTimeUpdate = () => {if(this.isVisible&&this.player.backendType==='starfish'&&Date.now()-(this._lastNativeUpdate||0)>1000){this._lastNativeUpdate=Date.now();this.update();}});
        }
    }

    destroy() {
        if (this.player && this._onPlayerUpdate) {
            this.player.off('playbackstart', this._onPlayerUpdate);
            this.player.off('mediastreamschange', this._onPlayerUpdate);
            this.player.off('timeupdate', this._onNativeTimeUpdate);
        }
        if (this.$el && this.$el.parentNode) {
            this.$el.parentNode.removeChild(this.$el);
        }
    }

    update() {
        if (!this.isVisible || !this.player || !this.$el) return;

        const contentEl = this.$el.querySelector('#playbackInfoContent');
        if (!contentEl) return;

        const previousScroll = contentEl.scrollTop;
        const nativeFields=()=>{
            const v=this.player.getNativeStatus?.()||{},f=v.format;
            if(!f)return [['Starfish',i18n.t('StarfishWaitingMetadata')]];
            const codec=x=>String(x||'none').replace(/[^a-zA-Z0-9 +_.-]/g,'').toUpperCase();
            const converted=f.audioTranscoded===true;
            const audio=f.audio==='none'?i18n.t('None'):Number(v.audioPacketsAccepted)>Number(v.formatAudioBase||0)
                ? (converted?codec(f.sourceAudio)+' → '+codec(f.audio):codec(f.audio)+' (copy)')
                : i18n.t('StarfishWaitingAudio');
            const bitrate=Number(f.audioOutputBitrate)>0?' @ '+Math.round(f.audioOutputBitrate/1000)+' kbps':'';
            const videoBitrate=Number(v.videoOutputBitrate);
            const outputBitrate=Number.isFinite(videoBitrate)&&videoBitrate>0
                ? (videoBitrate/1e6).toFixed(1)+' Mbps' : '—';
            return [
                [i18n.t('StarfishAudioTV'),audio+(Number(v.audioPacketsAccepted)>Number(v.formatAudioBase||0)?bitrate:'')],
                [i18n.t('StarfishAudioChannels'),Number(f.sourceAudioChannels)+' → '+Number(f.audioChannels)],
                [i18n.t('StarfishAudioRate'),Number(f.audioRate)+' Hz'],
                [i18n.t('LabelVideoInfo'),codec(f.video)+' '+Number(f.width)+'×'+Number(f.height)],
                [i18n.t('StarfishVideoOutputBitrate'),outputBitrate],
                [i18n.t('StarfishDvConfigured'),Number(f.sourceDvProfile)>0?'P'+Number(f.sourceDvProfile)+' → P'+Number(f.outputDvProfile):'—'],
                [i18n.t('StarfishSeekCounters'),(Number(v.nativeSeekTotal??v.nativeSeekCount)||0)+' / '+(Number(v.restartSeekTotal??v.restartSeekCount)||0)],
                ...(!this.player.localPlayback?[[i18n.t('StarfishNetworkReader'),f.httpReadAhead===true?'Phase3D HTTP / Range':'FFmpeg HTTP']]:[]),
                [i18n.t('StarfishQueue'),((Number(v.queuedVideoMs)||0)/1000).toFixed(2)+' / '+((Number(v.queuedAudioMs)||0)/1000).toFixed(2)+' s'],
                [i18n.t('StarfishQueueMemory'),((Number(v.queuedBytes)||0)/1048576).toFixed(1)+' / '+((Number(v.peakQueueBytes)||0)/1048576).toFixed(1)+' MiB'],
                [i18n.t('StarfishRebuffers'),Number(v.rebuffers)||0],
                [i18n.t('LabelDroppedFrames'),Number(v.droppedReported)||0]
            ];
        };
        if (this.player.localPlayback) {
            const v = this.player.getNativeStatus();
            const f = v.format || {};
            const section = (title, fields) => {
                const el = document.createElement('div');
                el.className = 'pi-section';
                if (title) {
                    const heading = document.createElement('div');
                    heading.className = 'pi-section-title';
                    heading.textContent = title;
                    el.appendChild(heading);
                }
                for (const [label, value] of fields) {
                    const row = document.createElement('div');
                    row.className = 'pi-row';
                    const l = document.createElement('span');
                    l.className = 'pi-label';
                    l.textContent = label;
                    const r = document.createElement('span');
                    r.className = 'pi-value';
                    r.textContent = String(value);
                    row.append(l, r);
                    el.appendChild(row);
                }
                contentEl.appendChild(el);
            };
            const present = (n, format) => Number(n) > 0 ? format(Number(n)) : '—';
            contentEl.textContent = '';
            section('', [
                [i18n.t('LabelPlayer'), 'Starfish Integrated'],
                [i18n.t('LabelPlayMethod'), i18n.t('DirectPlaying')],
                [i18n.t('LabelProtocol'), 'USB / local'],
                [i18n.t('LabelSubtitleRenderer'), this.player.getSubtitleRendererName()],
                [i18n.t('Duration'), Math.floor(this.player.getDurationTicks() / 1e7) + ' s']
            ]);
            section(i18n.t('StarfishTvProcessing'), nativeFields());
            section(i18n.t('LabelOriginalMediaInfo'), [
                [i18n.t('LabelSize'), present(f.fileBytes, n => (n / 1048576).toFixed(1) + ' MiB')],
                [i18n.t('LabelBitrate'), present(f.bitrate, n => (n / 1e6).toFixed(1) + ' Mbps')],
                [i18n.t('LabelVideoCodec'), String(f.video || '—').toUpperCase()],
                [i18n.t('LabelVideoResolution'), f.width && f.height ? f.width + '×' + f.height : '—'],
                [i18n.t('LabelFrameRate'), f.configuredFps || '—'],
                [i18n.t('LabelVideoRangeType'), Number(f.sourceDvProfile) > 0 ? 'Dolby Vision P' + f.sourceDvProfile :
                    Number(f.transfer) === 16 ? 'PQ' : Number(f.transfer) === 18 ? 'HLG' : '—'],
                [i18n.t('LabelAudioCodec'), String(f.sourceAudio || '—').toUpperCase()],
                [i18n.t('LabelAudioChannels'), present(f.sourceAudioChannels, n => n)],
                [i18n.t('LabelAudioSampleRate'), present(f.sourceAudioRate, n => n + ' Hz')]
            ]);
            this._restoreScroll(contentEl, previousScroll);
            return;
        }
        const mediaSource = this.player.getCurrentMediaSource();
        // The player's resolved method: MediaHelper alone reads a forced remux,
        // whose URL lists VideoCodecNotSupported, as a transcode
        const resolvedPlayMethod = typeof this.player.getCurrentPlayMethod === 'function'
            ? this.player.getCurrentPlayMethod()
            : null;
        const playMethod = mediaSource ? (resolvedPlayMethod || MediaHelper.getPlayMethod(mediaSource)) : 'DirectPlay';
        
        /*
         * -----------------------------------------------------------------
         * Resolve Active Backend Display Label
         * -----------------------------------------------------------------
         * Check the exact backendType exposed by JellyfinPlayer. Supports:
         * - 'exoplayer': Android Media3 native player
         * - 'movi': Desktop WebCodecs/WASM player
         * - 'webos': LG webOS native media player
         * - 'tizen': Samsung Tizen AVPlay hardware engine
         * - 'html5': Standard browser HTML5 video element
         * -----------------------------------------------------------------
         */
        let playerType = i18n.t('Unknown');
        if (this.player.backendType === 'starfish') {
            playerType = 'Starfish Integrated';
        } else if (this.player.backendType === 'exoplayer') {
            playerType = 'ExoPlayer';
        } else if (this.player.backendType === 'movi') {
            playerType = 'Movi Player';
        } else if (this.player.backendType === 'webos' || platformInfo.isWebOS) {
            playerType = 'WebOS Player';
        } else if (this.player.backendType === 'tizen') {
            playerType = 'Tizen AVPlayer';
        } else if (this.player.backendType === 'html5') {
            playerType = 'Html Player';
        } else if (platformInfo.isAndroid) {
            playerType = 'ExoPlayer';
        } else {
            playerType = this.player.useTizenPlayer ? 'Tizen AVPlayer' : 'Html Player';
        }

        const api = this.osd.api;
        const protocol = api?.serverUrl?.startsWith('https') ? 'https' : 'http';
        const streamType = this.player.getStreamType ? this.player.getStreamType() : i18n.t('Video');

        const getBitrate = (obj) => obj?.Bitrate || obj?.bitrate || obj?.AverageBitrate || obj?.averageBitrate || obj?.BitRate || 0;

        // Video Info
        const containerRect = this.player.container?.getBoundingClientRect();
        const playerDimensions = containerRect ? `${Math.round(containerRect.width)}x${Math.round(containerRect.height)}` : i18n.t('None');
        
        let videoRes = i18n.t('None');
        let droppedFrames = 0;
        let corruptedFrames = 0;

        const streams = mediaSource?.MediaStreams || [];
        const videoStream = streams.find(s => s.Type?.toLowerCase() === 'video');
        
        const audioIndex = this.player.getCurrentAudioStreamIndex ? this.player.getCurrentAudioStreamIndex() : -1;
        let activeAudioStream = streams.find(s => s.Type?.toLowerCase() === 'audio' && s.Index === audioIndex) 
                             || streams.find(s => s.Type?.toLowerCase() === 'audio');

        if (!platformInfo.isWebOS && activeAudioStream && !getBitrate(activeAudioStream)) {
            const streamWithBitrate = streams.find(s => s.Type?.toLowerCase() === 'audio' && getBitrate(s));
            if (streamWithBitrate) activeAudioStream = streamWithBitrate;
        }

        if (!this.player.useTizenPlayer) {
            const video = this.player._backend?._videoElement; 
            const backend = this.player._backend;
            if (this.player.backendType === 'exoplayer' && backend?.videoWidth && backend?.videoHeight) {
                videoRes = `${backend.videoWidth}x${backend.videoHeight}`;
            } else if (video) {
                if (video.videoWidth && video.videoHeight) {
                    videoRes = `${video.videoWidth}x${video.videoHeight}`;
                } else if (videoStream) {
                    videoRes = `${videoStream.Width || videoStream.width || '?' }x${videoStream.Height || videoStream.height || '?'}`;
                }
                if (video.getVideoPlaybackQuality) {
                    const quality = video.getVideoPlaybackQuality();
                    droppedFrames = quality.droppedVideoFrames;
                    corruptedFrames = quality.corruptedVideoFrames || 0;
                }
            } else if (videoStream) {
                videoRes = `${videoStream.Width || videoStream.width || '?' }x${videoStream.Height || videoStream.height || '?'}`;
            }
        } else {
            if (videoStream) {
                videoRes = `${videoStream.Width || videoStream.width || '?' }x${videoStream.Height || videoStream.height || '?'}`;
            }
        }

        // Frame rate — prefer AverageFrameRate; fall back to RealFrameRate
        const frameRateRaw = videoStream?.AverageFrameRate || videoStream?.RealFrameRate;
        const frameRateDisplay = frameRateRaw
            ? parseFloat(frameRateRaw).toFixed(3) + ' fps'
            : i18n.t('None');

        const createSection = (title, fields) => `
            <div class="pi-section">
                ${title ? `<div class="pi-section-title">${title}</div>` : ''}
                ${fields.map(f => `
                    <div class="pi-row">
                        <span class="pi-label">${f.label}</span>
                        <span class="pi-value">${f.value}</span>
                    </div>
                `).join('')}
            </div>
        `;

        let html = '';
        let displayPlayMethod = playMethod;
        if (playMethod === 'DirectPlay') {
            displayPlayMethod = i18n.t('DirectPlaying');
        } else if (playMethod === 'Remux') {
            displayPlayMethod = i18n.t('Remuxing');
        } else if (playMethod === 'DirectStream') {
            displayPlayMethod = i18n.t('DirectStreaming');
        } else if (playMethod === 'Transcode') {
            displayPlayMethod = i18n.t('Transcoding');
        }
        
        // Fetch the user-friendly name of the current active subtitle renderer engine
        const subtitleRenderer = this.player.getSubtitleRendererName ? this.player.getSubtitleRendererName() : i18n.t('None');

        html += createSection('', [
            { label: i18n.t('LabelPlayer'), value: playerType },
            { label: i18n.t('LabelPlayMethod'), value: displayPlayMethod },
            { label: i18n.t('LabelProtocol'), value: protocol },
            { label: i18n.t('LabelStreamType'), value: streamType },
            // Display the current subtitle rendering pipeline as a dedicated field
            { label: i18n.t('LabelSubtitleRenderer') || 'Subtitle Renderer', value: subtitleRenderer }
        ]);

        html += createSection(i18n.t('LabelVideoInfo'), [
            { label: i18n.t('LabelPlayerDimensions'), value: playerDimensions },
            { label: i18n.t('LabelVideoResolution'), value: videoRes },
            { label: i18n.t('LabelFrameRate'), value: frameRateDisplay },
            { label: i18n.t('LabelDroppedFrames'), value: droppedFrames },
            { label: i18n.t('LabelCorruptedFrames'), value: corruptedFrames }
        ]);

        if(this.player.backendType==='starfish')html+=createSection(i18n.t('StarfishTvProcessing'),nativeFields().map(([label,value])=>({label,value})));

        if (playMethod !== 'DirectPlay') {
            const transcodeStatus = MediaHelper.getTranscodeStatus(mediaSource);
            // A remux copies both streams, a direct stream the video
            const isVideoDirect = playMethod === 'Remux' || playMethod === 'DirectStream' || transcodeStatus.isVideoDirect;
            const isAudioDirect = playMethod === 'Remux' || transcodeStatus.isAudioDirect;

            // Parse output codec and bitrate from the TranscodingUrl query string.
            // The server always includes these params, so we use them to show what
            // the stream is actually being transcoded TO (e.g. DTS → AAC @ 256 kbps).
            const transUrl = mediaSource?.TranscodingUrl || '';
            const outVideoCodec  = (transUrl.match(/[?&]VideoCodec=([^&]+)/) || [])[1]?.split(',')[0]?.toUpperCase();
            // The server encodes the audio to one of the listed codecs, not always the
            // first (AC-3 for AudioCodec=eac3,ac3 from DTS:X 7.1), so all are named
            const outAudioCodec  = (transUrl.match(/[?&]AudioCodec=([^&]+)/) || [])[1]?.split(',').join('/').toUpperCase();
            const outAudioBpsRaw = parseFloat((transUrl.match(/[?&]AudioBitrate=([^&]+)/) || [])[1]);
            const outAudioBps    = outAudioBpsRaw ? (outAudioBpsRaw / 1000).toFixed(0) + ' kbps' : null;

            // Build human-readable codec strings: "SRC (copy)" or "SRC → OUT @ BITRATE"
            const srcVideo = videoStream?.Codec?.toUpperCase() || i18n.t('None');
            const srcAudio = activeAudioStream?.Codec?.toUpperCase() || i18n.t('None');
            const vCodecLabel = isVideoDirect
                ? `${srcVideo} (copy)`
                : `${srcVideo} → ${outVideoCodec || '?'}`;
            const aCodecLabel = isAudioDirect
                ? `${srcAudio} (copy)`
                : `${srcAudio} → ${outAudioCodec || '?'}${outAudioBps ? ' @ ' + outAudioBps : ''}`;

            // Show the bitrate cap that triggered transcoding (or manual user override)
            const manualBitrate = this.player.getMaxBitrate();
            const globalBitrate = PlayerSettings.get('maxBitrateInternet');
            const effectiveLimit = manualBitrate || globalBitrate;
            const limitDisplay = effectiveLimit ? (effectiveLimit / 1000000).toFixed(1) + ' Mbps' : i18n.t('Unlimited');

            // Parse and display the exact transcode reasons from the server
            const reasonsMatch = transUrl.match(/[?&]TranscodeReasons=([^&]+)/);
            const reasons = reasonsMatch
                ? decodeURIComponent(reasonsMatch[1]).split(',').map(r => r.trim()).filter(Boolean)
                : [];
            // A forced remux asks for a video copy, which current Jellyfin drops from
            // an HLS request and reports as VideoCodecNotSupported while it copies the video
            const shownReasons = isVideoDirect ? reasons.filter(r => r !== 'VideoCodecNotSupported') : reasons;
            const reasonsDisplay = shownReasons.length ? shownReasons.join(', ') : null;

            const transFields = [
                { label: i18n.t('LabelVideoCodec'), value: vCodecLabel },
                { label: i18n.t('LabelAudioCodec'), value: aCodecLabel },
                { label: i18n.t('LabelRemoteClientBitrateLimit'), value: limitDisplay }
            ];

            if (reasonsDisplay) {
                transFields.push({
                    label: i18n.t('LabelTranscodeReasons') || 'Transcode Reason',
                    value: reasonsDisplay
                });
            }

            html += createSection(i18n.t('LabelTranscodingInfo'), transFields);
        }

        if (mediaSource) {
            const sizeMb = mediaSource.Size ? (mediaSource.Size / (1024 * 1024)).toFixed(1) + ' MiB' : i18n.t('None');
            const totalBitrateVal = getBitrate(mediaSource);
            const totalBitrate = totalBitrateVal ? (totalBitrateVal / 1000000).toFixed(1) + ' Mbps' : i18n.t('None');
            
            const vBitrateVal = getBitrate(videoStream) || (!platformInfo.isWebOS ? totalBitrateVal : 0);
            const videoBitrate = vBitrateVal ? (vBitrateVal / 1000000).toFixed(1) + ' Mbps' : i18n.t('None');

            const aBitrateVal = getBitrate(activeAudioStream);
            const audioBitrate = aBitrateVal ? (aBitrateVal / 1000).toFixed(0) + ' kbps' : i18n.t('None');
            
            html += createSection(i18n.t('LabelOriginalMediaInfo'), [
                { label: i18n.t('LabelProfileContainer'), value: mediaSource.Container || i18n.t('None') },
                { label: i18n.t('LabelSize'), value: sizeMb },
                { label: i18n.t('LabelBitrate'), value: totalBitrate },
                { label: i18n.t('LabelVideoCodec'), value: (videoStream?.Codec?.toUpperCase() || i18n.t('None')) + (videoStream?.Profile ? ' ' + videoStream.Profile : '') },
                { label: i18n.t('LabelVideoBitrate'), value: videoBitrate },
                // VideoRangeType is the detailed string ("HDR10", "HDR10Plus", "DOVI",
                // "DOVIWithHDR10Plus", etc.) reported by the server from the file's codec
                // metadata. VideoRange is a coarse integer enum that only resolves to
                // "HDR" or "SDR" — useless for diagnosing which HDR format is active.
                { label: i18n.t('LabelVideoRangeType'), value: videoStream?.VideoRangeType || videoStream?.VideoRange || 'SDR' },
                { label: i18n.t('LabelAudioCodec'), value: (activeAudioStream?.Codec?.toUpperCase() || i18n.t('None')) + (activeAudioStream?.Profile ? ' ' + activeAudioStream.Profile : '') },
                { label: i18n.t('LabelAudioBitrate'), value: audioBitrate },
                { label: i18n.t('LabelAudioChannels'), value: activeAudioStream?.Channels || i18n.t('None') },
                { label: i18n.t('LabelAudioSampleRate'), value: activeAudioStream?.SampleRate ? activeAudioStream.SampleRate + ' Hz' : i18n.t('None') }
            ]);
        }

        if (contentEl.innerHTML !== html) contentEl.innerHTML = html;
        if (platformInfo.isWebOS) this._restoreScroll(contentEl, previousScroll);
    }

    _restoreScroll(content, position) {
        content.scrollTop = Math.min(position, Math.max(0, content.scrollHeight - content.clientHeight));
        const hint = this.$el.querySelector('.playback-info-scroll');
        if (hint) hint.hidden = content.scrollHeight <= content.clientHeight + 1;
    }

    _scrollInfo(direction) {
        const content = this.$el.querySelector('#playbackInfoContent');
        if (!content) return false;
        const max = Math.max(0, content.scrollHeight - content.clientHeight);
        if (max <= 1) return false;
        const step = Math.max(80, Math.round(content.clientHeight * 0.35));
        content.scrollTop = Math.max(0, Math.min(max, content.scrollTop + direction * step));
        return true;
    }

    handleKey(key) {
        if (!this.isVisible) return false;
        if (this.ignoreInputUntil && Date.now() < this.ignoreInputUntil) return true;

        const currentEl = this.osd._cachedOverlayRow[this.osd._currentFocusIndex];
        const isClose = currentEl?.classList.contains('playback-info-close');

        switch (key) {
            case 'left':
            case 'right': {
                const isRTL = document.documentElement.dir === 'rtl';
                const isEscapeKey = (isRTL && key === 'right') || (!isRTL && key === 'left');

                if (isEscapeKey && isClose) {
                    // 1. Try Offset Close
                    const idx = this.osd._cachedOverlayRow.findIndex(el => el.classList.contains('osd-offset-close'));
                    if (idx !== -1) {
                        this.osd._currentFocusIndex = idx;
                        this.osd.activeMenu = this.osd.subtitleOffset; // Switch control to SubtitleOffset
                        this.osd._updateFocus();
                        return true;
                    }
                    // 2. Go to Player Close (Header)
                    this.osd._currentFocusRow = 0;
                    this.osd._currentFocusIndex = 0;
                    this.osd.activeMenu = null; // Return to main OSD
                    this.osd.show(); // Ensure OSD is visible
                    this.osd._updateFocus();
                    return true;
                }
                return true;
            }
            case 'up':
                if (platformInfo.isWebOS) this._scrollInfo(-1);
                return true;
            case 'down': {
                if (platformInfo.isWebOS && this._scrollInfo(1)) return true;
                // Go to Play/Pause (Controls Row 1), usually index ~2
                this.osd._currentFocusRow = 1;
                // Find index of togglePlay
                const playIdx = this.osd._findActionIndex('togglePlay');
                this.osd._currentFocusIndex = playIdx !== -1 ? playIdx : 2; 
                this.osd.show(); // Ensure OSD is visible
                this.osd._updateFocus();
                return true;
            }
            case 'enter':
            case 'select':
                this.osd.togglePlaybackInfo(false);
                return true;
            case 'back':
                this.osd.togglePlaybackInfo(false);
                return true;
        }
        return true; 
    }
}