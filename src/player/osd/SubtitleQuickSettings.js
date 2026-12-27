import BaseMenu from './BaseMenu.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { i18n } from '../../utils/i18n.js';
import { platformInfo } from '../../utils/PlatformInfo.js';

/**
 * SubtitleQuickSettings
 * 
 * A comprehensive modal for the OSD that allows real-time subtitle customization.
 * Features:
 * - Appearance settings (Size, Font, Color, Opacity).
 * - Position settings (Vertical, Custom Offset).
 * - Shadow/Background customization.
 * - Dynamic visibility for dependent sliders.
 * - Synchronization with global PlayerSettings.
 */
export default class SubtitleQuickSettings extends BaseMenu {
    constructor(osdController) {
        super(osdController);
        this.isModal = true;
        this.focusIndex = 0;
        this.items = [];
    }

    open() {
        this.focusIndex = 0;
        this.render();
        this.show();

        // Prevent immediate key handling (e.g. the Enter key that opened the menu)
        this.inputBlocked = true;
        setTimeout(() => {
            this.inputBlocked = false;
        }, 300);
    }

    render() {
        if (!this.$el) {
            this.$el = document.createElement('div');
            this.$el.className = 'track-menu-overlay subtitle-settings-overlay';
            this.mountMenuOverlay();

            this.$el.addEventListener('click', (e) => {
                if (e.target === this.$el) {
                    this.osd.closeMenu();
                }
            });
        }

        // Generate items list based on current settings
        this._buildItems();

        const itemsHtml = this.items.map((item, i) => this._renderItem(item, i)).join('');

        this.$el.innerHTML = `
            <div class="track-menu subtitle-settings-menu">
                <div class="track-menu-title">${i18n.t('SubtitleAppearance')}</div>
                <div class="track-menu-options">
                    ${itemsHtml}
                </div>
            </div>
        `;

        this._updateSliderFills();

        this._bindEvents();
        this.updateFocus();
    }

    _buildItems() {
        const verticalPos = PlayerSettings.get('subtitleVerticalPosition');
        const bgColor = PlayerSettings.get('subtitleTextBackground');
        const shadowType = PlayerSettings.get('subtitleDropShadow');

        // Check if we are currently rendering ASS subtitles
        const isASS = Boolean(this.osd?.player?._subtitleManager?.isASSActive?.());

        // Check if we are currently rendering PGS bitmap subtitles
        const isPGS = Boolean(this.osd?.player?._subtitleManager?.isPGSActive?.());

        // Determine if standard text-rendered subtitles are active
        const isText = !isASS && !isPGS;

        // Master toggle for ASS style modifications (default: false)
        const enableAssMods = PlayerSettings.get('enableAssStyleModifications') === true;

        // Whether the outline/shadow user overrides are enabled (default: true)
        const overrideOutlineShadow = PlayerSettings.get('subtitleOverrideAssOutlineShadow') !== false;

        // Whether ASS fonts override is enabled (default: false)
        const overrideAssFonts = PlayerSettings.get('subtitleOverrideAssFonts') === true;

        // Check if a secondary subtitle track is active
        // osd.currentSecondarySubtitleIndex is -1 when no secondary track is selected
        const hasSecondary = this.osd && this.osd.currentSecondarySubtitleIndex !== undefined &&
            this.osd.currentSecondarySubtitleIndex !== -1 &&
            this.osd.currentSecondarySubtitleIndex !== null;

        this.items = [
            // Position
            {
                id: 'position',
                type: 'select',
                label: i18n.t('VerticalPosition'),
                labelKey: 'VerticalPosition',
                key: 'subtitleVerticalPosition',
                visible: isText,
                options: [
                    { value: '-1', label: i18n.t('BottomLow') },
                    { value: '-2', label: i18n.t('BottomStandard') },
                    { value: '-3.6', label: i18n.t('BottomHigh') },
                    { value: '0', label: i18n.t('Top') },
                    { value: '2', label: i18n.t('TopLow') },
                    { value: 'custom', label: i18n.t('CustomAbsolute') }
                ]
            },
            {
                id: 'customPosition',
                type: 'slider',
                label: i18n.t('AbsolutePosition'),
                labelKey: 'AbsolutePosition',
                key: 'subtitleVerticalPositionCustom',
                min: 0, max: 100, step: 1, unit: '%',
                visible: isText && verticalPos === 'custom'
            },
            /*
             * -----------------------------------------------------------------
             * Shift Text Subtitles Above Controls
             * -----------------------------------------------------------------
             * Allows remote users to toggle dynamic vertical shift for text
             * subtitles directly within the quick settings menu.
             * -----------------------------------------------------------------
             */
            {
                id: 'subtitleOsdDodging',
                type: 'select',
                label: i18n.t('LabelSubtitleOsdDodging') || 'Shift Text Subtitles',
                labelKey: 'LabelSubtitleOsdDodging',
                key: 'subtitleOsdDodging',
                visible: isText,
                options: [
                    { value: true, label: i18n.t('On') },
                    { value: false, label: i18n.t('Off') }
                ]
            },

            // Appearance
            {
                id: 'size',
                type: 'select',
                label: i18n.t('LabelTextSize'),
                labelKey: 'LabelTextSize',
                key: 'subtitleSize',
                visible: isText,
                options: [
                    { value: 'small', label: i18n.t('Small') },
                    { value: 'medium', label: i18n.t('Medium') },
                    { value: 'mediumlarge', label: i18n.t('MediumLarge') },
                    { value: 'large', label: i18n.t('Large') },
                    { value: 'larger', label: i18n.t('Larger') },
                    { value: 'extralarge', label: i18n.t('ExtraLarge') },
                    { value: 'custom', label: i18n.t('Custom') }
                ]
            },
            {
                id: 'customSize',
                type: 'slider',
                label: i18n.t('CustomSize'),
                labelKey: 'CustomSize',
                key: 'subtitleSizeCustomValue',
                min: 1, max: 20, step: 0.1, unit: 'vh',
                visible: isText && PlayerSettings.get('subtitleSize') === 'custom'
            },
            {
                id: 'font',
                type: 'select',
                label: i18n.t('FontFamily'),
                labelKey: 'FontFamily',
                key: 'subtitleFont',
                visible: isText,
                options: [
                    { value: '', label: i18n.t(platformInfo.isWebOS ? 'DefaultWebOSSans' : 'DefaultTizenSans') },
                    { value: 'fallback-font', label: i18n.t('JellyfinFallbackFont') || 'Jellyfin Fallback Font' },
                    { value: 'poppins', label: i18n.t('ModernPoppins') },
                    { value: 'noto-arabic', label: i18n.t('ArabicNotoSans') },
                    { value: 'typewriter', label: i18n.t('Typewriter') },
                    { value: 'print', label: i18n.t('Print') },
                    { value: 'console', label: i18n.t('Console') },
                    { value: 'cursive', label: i18n.t('Cursive') },
                    { value: 'casual', label: i18n.t('Casual') },
                    { value: 'smallcaps', label: i18n.t('SmallCaps') },
                    { value: 'silkscreen', label: i18n.t('FontSilkscreen') || 'Silkscreen' },
                    { value: 'space-grotesk', label: i18n.t('FontSpaceGrotesk') || 'Space Grotesk' },
                    { value: 'retrotech', label: i18n.t('FontRetrotech') || 'RETROTECH' },
                    { value: 'kitty', label: i18n.t('FontKitty') || 'Kitty' },
                    { value: 'inter', label: i18n.t('FontInter') || 'Inter' },
                    { value: 'proxima', label: i18n.t('FontProxima') || 'Proxima Nova' },
                    { value: 'baloo', label: i18n.t('FontBaloo') || 'Baloo Bhaijaan 2' },
                    { value: 'opendyslexic', label: i18n.t('FontOpenDyslexic') || 'OpenDyslexic' },
                    { value: 'atkinson', label: i18n.t('FontAtkinson') || 'Atkinson Hyperlegible' },
                    { value: 'manrope', label: i18n.t('FontManrope') || 'Manrope' }
                ]
            },
            {
                id: 'weight',
                type: 'select',
                label: i18n.t('FontWeight'),
                labelKey: 'FontWeight',
                key: 'subtitleWeight',
                visible: isText,
                options: [
                    { value: 'normal', label: i18n.t('Normal') },
                    { value: 'bold', label: i18n.t('Bold') }
                ]
            },

            /* -------------------------------------------------------------
               SDR Subtitle Text Color
               Allows setting the text color when viewing SDR content.
               ------------------------------------------------------------- */
            {
                id: 'textColorSdr',
                type: 'select',
                label: i18n.t('TextColorSdr'),
                labelKey: 'TextColorSdr',
                key: 'subtitleTextColor',
                visible: isText,
                options: [
                    { value: '#ffffff', label: i18n.t('SubtitleWhite') },
                    { value: '#d3d3d3', label: i18n.t('LightGrey') },
                    { value: '#a9a9a9', label: i18n.t('DarkGrey') },
                    { value: '#000000', label: i18n.t('SubtitleBlack') },
                    { value: '#ffff00', label: i18n.t('SubtitleYellow') },
                    { value: '#00ffff', label: i18n.t('SubtitleCyan') },
                    { value: '#0000ff', label: i18n.t('SubtitleBlue') }
                ]
            },

            /* -------------------------------------------------------------
               HDR Subtitle Text Color
               Allows setting a dedicated text color when viewing HDR content.
               ------------------------------------------------------------- */
            {
                id: 'textColorHdr',
                type: 'select',
                label: i18n.t('TextColorHdr'),
                labelKey: 'TextColorHdr',
                key: 'subtitleTextColorHdr',
                visible: isText,
                options: [
                    { value: '#ffffff', label: i18n.t('SubtitleWhite') },
                    { value: '#d3d3d3', label: i18n.t('LightGrey') },
                    { value: '#a9a9a9', label: i18n.t('DarkGrey') },
                    { value: '#000000', label: i18n.t('SubtitleBlack') },
                    { value: '#ffff00', label: i18n.t('SubtitleYellow') },
                    { value: '#00ffff', label: i18n.t('SubtitleCyan') },
                    { value: '#0000ff', label: i18n.t('SubtitleBlue') }
                ]
            },

            /* -------------------------------------------------------------
               Subtitle Color Override Toggle
               -------------------------------------------------------------
               unambiguous direct control: allows users to choose whether
               embedded font or WebVTT color tags in external subtitles
               should be overridden by their chosen subtitle color.
               
               - Off (default): honors embedded author styling (<c.yellow>,
                 STYLE block classes, hex colors) and falls back to the
                 user's configured subtitle color when no color is specified.
               - On: cleanly suppresses embedded color tags and forces all
                 lines to render in the user's customized subtitle color.
               ------------------------------------------------------------- */
            {
                id: 'overrideColors',
                type: 'select',
                label: i18n.t('SubtitleOverrideColors') || 'Override Subtitle Colors',
                labelKey: 'SubtitleOverrideColors',
                key: 'subtitleOverrideColors',
                visible: isText,
                options: [
                    { value: true, label: i18n.t('On') },
                    { value: false, label: i18n.t('Off') }
                ]
            },

            /* -------------------------------------------------------------
               SDR Subtitle Opacity Slider
               Allows precise opacity adjustments when viewing standard range media.
               ------------------------------------------------------------- */
            {
                id: 'textOpacitySdr',
                type: 'slider',
                label: i18n.t('TextOpacitySdr'),
                labelKey: 'TextOpacitySdr',
                key: 'subtitleTextOpacity',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
                visible: isText
            },

            /* -------------------------------------------------------------
               HDR Subtitle Opacity Slider
               Allows separate precise control when viewing HDR media (high peak brightness).
               ------------------------------------------------------------- */
            {
                id: 'textOpacityHdr',
                type: 'slider',
                label: i18n.t('TextOpacityHdr'),
                labelKey: 'TextOpacityHdr',
                key: 'subtitleTextOpacityHdr',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
                visible: isText
            },

            /* -------------------------------------------------------------
               SDR Graphic Subtitle Opacity Slider
               Allows precise opacity adjustments for bitmap subtitles in SDR.
               ------------------------------------------------------------- */
            {
                id: 'pgsOpacitySdr',
                type: 'slider',
                label: i18n.t('PgsOpacitySdr'),
                labelKey: 'PgsOpacitySdr',
                key: 'subtitlePgsOpacity',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
                visible: isPGS
            },

            /* -------------------------------------------------------------
               HDR Graphic Subtitle Opacity Slider
               Allows dimming bitmap subtitles in HDR to prevent eye strain.
               ------------------------------------------------------------- */
            {
                id: 'pgsOpacityHdr',
                type: 'slider',
                label: i18n.t('PgsOpacityHdr'),
                labelKey: 'PgsOpacityHdr',
                key: 'subtitlePgsOpacityHdr',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
                visible: isPGS
            },

            // Background
            {
                id: 'bg',
                type: 'select',
                label: i18n.t('BackgroundColor'),
                labelKey: 'BackgroundColor',
                key: 'subtitleTextBackground',
                visible: isText,
                options: [
                    { value: 'transparent', label: i18n.t('None') },
                    { value: '#000000', label: i18n.t('SubtitleBlack') },
                    { value: '#ffffff', label: i18n.t('SubtitleWhite') },
                    { value: '#d3d3d3', label: i18n.t('LightGrey') },
                    { value: '#a9a9a9', label: i18n.t('DarkGrey') },
                    { value: '#ffff00', label: i18n.t('SubtitleYellow') },
                    { value: '#00ffff', label: i18n.t('SubtitleCyan') },
                    { value: '#0000ff', label: i18n.t('SubtitleBlue') }
                ]
            },
            {
                id: 'bgOpacity',
                type: 'slider',
                label: i18n.t('BackgroundOpacity'),
                labelKey: 'BackgroundOpacity',
                key: 'subtitleBackgroundOpacity',
                min: 0, max: 100, step: 5, unit: '%',
                visible: isText && bgColor !== 'transparent'
            },

            // Shadow
            {
                id: 'shadow',
                type: 'select',
                label: i18n.t('TextShadow'),
                labelKey: 'TextShadow',
                key: 'subtitleDropShadow',
                visible: isText,
                options: [
                    { value: 'none', label: i18n.t('None') },
                    { value: 'uniform', label: i18n.t('Uniform') },
                    { value: 'border', label: i18n.t('Border') },
                    { value: 'uniform_border', label: i18n.t('UniformBorders') || 'Uniform + borders' },
                    { value: 'dropshadow', label: i18n.t('DropShadow') },
                    { value: 'raised', label: i18n.t('Raised') },
                    { value: 'depressed', label: i18n.t('Depressed') }
                ]
            },
            {
                id: 'borderWidth',
                type: 'slider',
                label: i18n.t('BorderWidth'),
                labelKey: 'BorderWidth',
                key: 'subtitleBorderWidth',
                min: 1, max: 20, step: 1, unit: 'px',
                visible: isText && (shadowType === 'border' || shadowType === 'uniform_border')
            },
            {
                id: 'borderOpacity',
                type: 'slider',
                label: i18n.t('BorderOpacity'),
                labelKey: 'BorderOpacity',
                key: 'subtitleBorderOpacity',
                min: 0, max: 100, step: 5, unit: '%',
                visible: isText && (shadowType === 'border' || shadowType === 'uniform_border')
            },
            {
                id: 'shadowColor',
                type: 'select',
                label: i18n.t('ShadowColor'),
                labelKey: 'ShadowColor',
                key: 'subtitleDropShadowColor',
                options: [
                    { value: '#000000', label: i18n.t('SubtitleBlack') },
                    { value: '#ffffff', label: i18n.t('SubtitleWhite') },
                    { value: '#ff0000', label: i18n.t('SubtitleRed') },
                    { value: '#00ff00', label: i18n.t('SubtitleGreen') },
                    { value: '#0000ff', label: i18n.t('SubtitleBlue') },
                    { value: '#ffff00', label: i18n.t('SubtitleYellow') },
                    { value: '#00ffff', label: i18n.t('SubtitleCyan') },
                    { value: '#ff00ff', label: i18n.t('SubtitleMagenta') },
                    { value: '#808080', label: i18n.t('Grey') }
                ],
                visible: isText && shadowType !== 'none'
            },
            {
                id: 'shadowOpacity',
                type: 'slider',
                label: i18n.t('ShadowOpacity'),
                labelKey: 'ShadowOpacity',
                key: 'subtitleDropShadowOpacity',
                min: 0, max: 100, step: 5, unit: '%',
                visible: isText && shadowType !== 'none' && shadowType !== 'border'
            },
            {
                id: 'shadowBlur',
                type: 'slider',
                label: i18n.t('ShadowBlur'),
                labelKey: 'ShadowBlur',
                key: 'subtitleDropShadowBlur',
                min: 0, max: 20, step: 1, unit: 'px',
                visible: isText && shadowType !== 'none' && shadowType !== 'border'
            },
            // Master toggle: when OFF, all ASS style modifications are disabled
            // and the subtitle renders with its original embedded styling.
            {
                id: 'enableAssStyleModifications',
                type: 'select',
                label: i18n.t('EnableAssStyleModifications') || 'Enable ASS Style Overrides',
                labelKey: 'EnableAssStyleModifications',
                key: 'enableAssStyleModifications',
                visible: isASS,
                options: [
                    { value: true, label: i18n.t('On') },
                    { value: false, label: i18n.t('Off') }
                ]
            },
            {
                id: 'overrideAssFonts',
                type: 'select',
                label: i18n.t('OverrideAssFonts'),
                labelKey: 'OverrideAssFonts',
                key: 'subtitleOverrideAssFonts',
                visible: isASS && enableAssMods,
                options: [
                    { value: true, label: i18n.t('On') },
                    { value: false, label: i18n.t('Off') }
                ]
            },
            {
                id: 'fontAss',
                type: 'select',
                // Check if overrideAssFonts is active. If so, label it as ASS Format Font Family.
                // If inactive, it acts as a Fallback Font for ASS format files.
                label: overrideAssFonts
                    ? (i18n.t('AssFontFamily') || 'ASS Format Font Family')
                    : (i18n.t('FallbackFontForAssFormat') || 'Fallback Font for ASS Format'),
                // Update the key used for localization lookup
                labelKey: overrideAssFonts ? 'AssFontFamily' : 'FallbackFontForAssFormat',
                key: 'subtitleFontAss',
                // Keep the font configuration selector visible whenever ASS styling is active,
                // regardless of whether overrideAssFonts is turned on or off.
                visible: isASS && enableAssMods,
                options: [
                    { value: '', label: i18n.t(platformInfo.isWebOS ? 'DefaultWebOSSans' : 'DefaultTizenSans') },
                    { value: 'fallback-font', label: i18n.t('JellyfinFallbackFont') || 'Jellyfin Fallback Font' },
                    { value: 'poppins', label: i18n.t('ModernPoppins') },
                    { value: 'noto-arabic', label: i18n.t('ArabicNotoSans') },
                    { value: 'typewriter', label: i18n.t('Typewriter') },
                    { value: 'print', label: i18n.t('Print') },
                    { value: 'console', label: i18n.t('Console') },
                    { value: 'cursive', label: i18n.t('Cursive') },
                    { value: 'casual', label: i18n.t('Casual') },
                    { value: 'smallcaps', label: i18n.t('SmallCaps') },
                    { value: 'silkscreen', label: i18n.t('FontSilkscreen') || 'Silkscreen' },
                    { value: 'space-grotesk', label: i18n.t('FontSpaceGrotesk') || 'Space Grotesk' },
                    { value: 'retrotech', label: i18n.t('FontRetrotech') || 'RETROTECH' },
                    { value: 'kitty', label: i18n.t('FontKitty') || 'Kitty' },
                    { value: 'inter', label: i18n.t('FontInter') || 'Inter' },
                    { value: 'proxima', label: i18n.t('FontProxima') || 'Proxima Nova' },
                    { value: 'baloo', label: i18n.t('FontBaloo') || 'Baloo Bhaijaan 2' },
                    { value: 'opendyslexic', label: i18n.t('FontOpenDyslexic') || 'OpenDyslexic' },
                    { value: 'atkinson', label: i18n.t('FontAtkinson') || 'Atkinson Hyperlegible' },
                    { value: 'manrope', label: i18n.t('FontManrope') || 'Manrope' }
                ]
            },
            {
                id: 'fontScaleAss',
                type: 'slider',
                label: i18n.t('FontScaleAss'),
                labelKey: 'FontScaleAss',
                key: 'subtitleFontScale',
                min: 0.5, max: 3.0, step: 0.1, unit: 'x',
                visible: isASS && enableAssMods
            },
            {
                id: 'bottomOffsetAss',
                type: 'slider',
                label: i18n.t('VerticalPositionAss'),
                labelKey: 'VerticalPositionAss',
                key: 'subtitleBottomOffset',
                min: -100, max: 750, step: 5, unit: 'px',
                visible: isASS && enableAssMods
            },
            {
                id: 'overrideOutlineShadow',
                type: 'select',
                label: i18n.t('OverrideOutlineShadow'),
                labelKey: 'OverrideOutlineShadow',
                key: 'subtitleOverrideAssOutlineShadow',
                visible: isASS && enableAssMods,
                options: [
                    { value: true, label: i18n.t('On') },
                    { value: false, label: i18n.t('Off') }
                ]
            },
            {
                id: 'outlineThicknessAss',
                type: 'slider',
                label: i18n.t('OutlineThicknessAss'),
                labelKey: 'OutlineThicknessAss',
                key: 'subtitleOutlineThickness',
                min: 0.0, max: 5.0, step: 0.1, unit: '',
                visible: isASS && enableAssMods && overrideOutlineShadow
            },
            {
                id: 'shadowThicknessAss',
                type: 'slider',
                label: i18n.t('ShadowThicknessAss'),
                labelKey: 'ShadowThicknessAss',
                key: 'subtitleShadowThickness',
                min: 0.0, max: 5.0, step: 0.1, unit: '',
                visible: isASS && enableAssMods && overrideOutlineShadow
            },
            {
                id: 'lineHeightAss',
                type: 'slider',
                label: i18n.t('VerticalSpacingAss'),
                labelKey: 'VerticalSpacingAss',
                key: 'subtitleLineHeight',
                min: -50, max: 50, step: 1, unit: 'px',
                visible: isASS && enableAssMods
            },
            {
                id: 'letterSpacingAss',
                type: 'slider',
                label: i18n.t('HorizontalSpacingAss'),
                labelKey: 'HorizontalSpacingAss',
                key: 'subtitleLetterSpacing',
                min: -20, max: 40, step: 0.5, unit: 'px',
                visible: isASS && enableAssMods
            },

            // ================================================================
            // SECONDARY SUBTITLE SETTINGS
            // Shown only when a secondary subtitle track is active and primary
            // is not ASS. Secondary inherits all appearance from primary —
            // only position and size are independently configurable here.
            //
            // Position slider is anchored from the screen bottom (0-100%),
            // matching primary subtitle architecture so cues expand upward
            // consistently without gaps between dual tracks.
            // ================================================================
            {
                id: 'secondaryPosition',
                type: 'slider',
                label: i18n.t('SecondarySubtitlePosition'),
                labelKey: 'SecondarySubtitlePosition',
                key: 'secondarySubtitleVerticalPositionCustom',
                min: 0, max: 100, step: 1, unit: '%',
                visible: hasSecondary
            },
            {
                id: 'secondarySize',
                type: 'select',
                label: i18n.t('SecondarySize'),
                labelKey: 'SecondarySize',
                key: 'secondarySubtitleSize',
                visible: hasSecondary,
                options: [
                    { value: 'smaller', label: i18n.t('Smaller') },
                    { value: 'small', label: i18n.t('Small') },
                    { value: 'medium', label: i18n.t('Medium') },
                    { value: 'large', label: i18n.t('Large') },
                    { value: 'larger', label: i18n.t('Larger') },
                    { value: 'extralarge', label: i18n.t('ExtraLarge') }
                ]
            }
        ];

        // Filter out invisible items
        this.items = this.items.filter(item => item.visible !== false &&
            // Native USB subtitles are rendered as literal UTF-8, not authored HTML.
            !(this.player.localPlayback && item.id === 'overrideColors'));
    }

    _renderItem(item, index) {
        const isFocused = index === this.focusIndex;
        const value = item.type === 'slider' ? item.value ?? PlayerSettings.get(item.key) : PlayerSettings.get(item.key);

        let controlHtml = '';
        if (item.type === 'select') {
            const currentOption = item.options.find(opt => String(opt.value) === String(value)) || item.options[0];
            controlHtml = `<div class="sub-setting-value">${currentOption.label}</div>`;
        } else if (item.type === 'slider') {
            const percent = ((value - item.min) / (item.max - item.min)) * 100;
            const sign = (item.id === 'offset' && value > 0) ? '+' : '';
            controlHtml = `
                <div class="sub-setting-slider-group">
                    <div class="osd-slider-container menu-slider">
                        <div class="osd-slider-track">
                            <div class="osd-slider-fill" data-percent="${percent}"></div>
                        </div>
                        <input type="range" class="osd-slider" min="${item.min}" max="${item.max}" step="${item.step}" value="${value}">
                    </div>
                    <span class="sub-setting-value">${sign}${value}${item.unit || ''}</span>
                </div>
            `;
        }

        return `
            <div class="track-option track-item subtitle-setting-item ${isFocused ? 'focused' : ''}" 
                 data-index="${index}" 
                 tabindex="0">
                <div class="sub-setting-label" data-i18n="${item.labelKey || ''}">${item.label}</div>
                <div class="sub-setting-control">${controlHtml}</div>
            </div>
        `;
    }

    _bindEvents() {
        if (!this.$el) return;

        // Clean up any previously registered active drag listeners if re-binding
        if (typeof this._cleanupActiveDrag === 'function') {
            this._cleanupActiveDrag();
            this._cleanupActiveDrag = null;
        }

        // Select all rendered setting items within the menu overlay
        const trackItems = this.$el.querySelectorAll('.track-item');

        trackItems.forEach((trackItem) => {
            const index = parseInt(trackItem.dataset.index, 10);
            const item = this.items[index];
            if (!item) return;

            /*
             * Click handling for menu item rows.
             * Discard TV keyboard-synthesized clicks (detail === 0 or coordinates (0, 0))
             * to avoid duplicate triggers when pressing Enter on remote controls.
             */
            trackItem.addEventListener('click', (e) => {
                if (this.inputBlocked) return;
                if (e.detail === 0 || (e.clientX === 0 && e.clientY === 0)) return;

                // If click occurred inside the slider container, allow the slider handler to manage it
                if (e.target.closest('.osd-slider-container')) return;

                e.stopPropagation();
                this.focusIndex = index;
                this.updateFocus();

                // For select items, clicking advances to the next option
                if (item.type === 'select') {
                    this._handleAdjust(1);
                }
            });

            /*
             * Slider handling for mouse, touch, and pointer events.
             * Provides immediate real-time feedback, smoothly updates the fill bar,
             * numeric indicator label, and refreshes active subtitle rendering.
             */
            if (item.type === 'slider') {
                const sliderContainer = trackItem.querySelector('.osd-slider-container');
                const slider = trackItem.querySelector('input[type="range"]');
                const fill = trackItem.querySelector('.osd-slider-fill');
                const valueDisplay = trackItem.querySelector('.sub-setting-value');

                if (!slider || !sliderContainer) return;

                // Calculate precision factor based on step definition
                const stepDecimals = (String(item.step).split('.')[1] || '').length;
                const factor = Math.pow(10, stepDecimals || 1);

                /**
                 * Applies the new slider numeric value, updating PlayerSettings,
                 * UI indicators, and triggering subtitle redraw.
                 * @param {number} val 
                 */
                const applySliderValue = (val) => {
                    val = Math.max(item.min, Math.min(item.max, val));
                    val = Math.round(val * factor) / factor;

                    slider.value = val;
                    PlayerSettings.set(item.key, val);

                    // Update track fill bar percentage
                    const percent = ((val - item.min) / (item.max - item.min)) * 100;
                    if (fill) {
                        fill.setAttribute('data-percent', percent);
                        fill.style.width = `${percent}%`;
                    }

                    // Update numeric indicator text
                    if (valueDisplay) {
                        const sign = (item.id === 'offset' && val > 0) ? '+' : '';
                        valueDisplay.textContent = `${sign}${val}${item.unit || ''}`;
                    }

                    // Request real-time subtitle update on active playback
                    if (this.player && this.player.refreshSubtitles) {
                        this.player.refreshSubtitles();
                    }
                };

                /**
                 * Computes slider value based on pointer X coordinates relative to the track.
                 * @param {MouseEvent|PointerEvent} e 
                 */
                const updateFromPointer = (e) => {
                    const rect = sliderContainer.getBoundingClientRect();
                    if (!rect.width) return;
                    const isRTL = document.documentElement.dir === 'rtl';
                    let fraction = (e.clientX - rect.left) / rect.width;
                    if (isRTL) fraction = 1 - fraction;
                    fraction = Math.max(0, Math.min(1, fraction));
                    const val = item.min + fraction * (item.max - item.min);
                    applySliderValue(val);
                };

                // Native input and change events from keyboard or direct range input interaction
                slider.addEventListener('input', (e) => {
                    e.stopPropagation();
                    applySliderValue(parseFloat(e.target.value));
                });
                slider.addEventListener('change', (e) => {
                    e.stopPropagation();
                    applySliderValue(parseFloat(e.target.value));
                });

                // Smooth pointer / mouse scrubbing across the full container height
                let isDragging = false;

                const onPointerMove = (e) => {
                    if (!isDragging) return;
                    updateFromPointer(e);
                };

                const onPointerUp = () => {
                    if (isDragging) {
                        isDragging = false;
                        window.removeEventListener('pointermove', onPointerMove);
                        window.removeEventListener('pointerup', onPointerUp);
                        window.removeEventListener('mousemove', onPointerMove);
                        window.removeEventListener('mouseup', onPointerUp);
                    }
                };

                const onPointerDown = (e) => {
                    if (this.inputBlocked) return;
                    if (e.detail === 0 || (e.clientX === 0 && e.clientY === 0)) return;
                    if (e.button !== undefined && e.button !== 0) return;

                    e.stopPropagation();
                    this.focusIndex = index;
                    this.updateFocus();

                    isDragging = true;
                    this._cleanupActiveDrag = onPointerUp;
                    updateFromPointer(e);

                    window.addEventListener('pointermove', onPointerMove);
                    window.addEventListener('pointerup', onPointerUp);
                    window.addEventListener('mousemove', onPointerMove);
                    window.addEventListener('mouseup', onPointerUp);
                };

                sliderContainer.addEventListener('pointerdown', onPointerDown);
                sliderContainer.addEventListener('mousedown', onPointerDown);
            }
        });
    }

    hide() {
        if (typeof this._cleanupActiveDrag === 'function') {
            this._cleanupActiveDrag();
            this._cleanupActiveDrag = null;
        }
        super.hide();
    }

    handleKey(key) {
        if (this.inputBlocked) return true;

        const maxIndex = this.items.length - 1;

        switch (key) {
            case 'up':
                if (this.focusIndex > 0) {
                    this.focusIndex--;
                } else {
                    this.focusIndex = maxIndex;
                }
                this.updateFocus();
                return true;
            case 'down':
                if (this.focusIndex < maxIndex) {
                    this.focusIndex++;
                } else {
                    this.focusIndex = 0;
                }
                this.updateFocus();
                return true;
            case 'left':
                this._handleAdjust(document.documentElement.dir === 'rtl' ? 1 : -1);
                return true;
            case 'right':
                this._handleAdjust(document.documentElement.dir === 'rtl' ? -1 : 1);
                return true;
            case 'enter':
                this._handleAdjust(1); // Cycling for select items
                return true;
            case 'back':
                this.hide();
                this.osd.toggleSettings(true);
                return true;
        }
        return false;
    }

    _handleAdjust(direction) {
        const item = this.items[this.focusIndex];
        if (!item) return;

        if (item.type === 'select') {
            const currentValue = String(PlayerSettings.get(item.key));
            const currentIndex = item.options.findIndex(opt => String(opt.value) === currentValue);
            let nextIndex = currentIndex + direction;

            if (nextIndex < 0) nextIndex = item.options.length - 1;
            if (nextIndex >= item.options.length) nextIndex = 0;

            const nextOption = item.options[nextIndex];
            PlayerSettings.set(item.key, nextOption.value);

            // Special case: Vertical Position affects Custom Offset
            // Background/Shadow affect their sliders
            this.render(); // Re-render to update dynamic visibility

        } else if (item.type === 'slider') {
            const currentValue = PlayerSettings.get(item.key);
            let nextValue = currentValue + (item.step * direction);

            // Clamp
            nextValue = Math.max(item.min, Math.min(item.max, nextValue));
            // Use 2 decimal places for better slider precision (e.g. 0.05 steps)
            nextValue = Math.round(nextValue * 100) / 100;

            PlayerSettings.set(item.key, nextValue);
            this.render();
        }

        // Apply changes immediately (most logic is in PlayerSettings.set listeners in PlayerPage/JellyfinPlayer)
        if (this.player && this.player.refreshSubtitles) {
            this.player.refreshSubtitles();
        }
    }

    updateFocus() {
        if (!this.$el) return;
        const items = this.$el.querySelectorAll('.track-item');
        items.forEach((opt, i) => {
            const isFocused = i === this.focusIndex;
            opt.classList.toggle('focused', isFocused);
            if (isFocused) {
                opt.focus();
                opt.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
        });
    }

    /**
     * Update all slider fill widths based on their data-percent attributes.
     * This is the CSP-Safe way to handle progress bar fills on Tizen.
     */
    _updateSliderFills() {
        if (!this.$el) return;
        const fills = this.$el.querySelectorAll('.osd-slider-fill');
        fills.forEach((fill) => {
            const percent = fill.getAttribute('data-percent');
            if (percent !== null) {
                fill.style.width = percent + '%';
            }
        });
    }
}
