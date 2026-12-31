import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { languageManager } from '../../../utils/LanguageManager.js';
import { detailsIcons } from '../../../utils/Icons.js';

export const TrackSelectionMenu = {
    _renderTrackSelectionMenu(title, tracks, currentIndex, onSelect) {
        // Store focus context for restoration
        this._prevFocus = focusManager.getFocused();
        this._prevSection = focusManager.getActiveSection();

        // Check if this is an audio or subtitle stream selection menu
        const isTrackSelection = title.toLowerCase().includes('subtitle') || title.toLowerCase().includes('audio');
        const totalRawTracks = tracks;
        let displayTracks = tracks;
        let isFiltered = false;

        if (isTrackSelection && languageManager.hasFavorites()) {
            if (!this._detailsShowAllTracks) {
                const filtered = tracks.filter(
                    (t) => t.Index === -1 || t.Index === currentIndex || languageManager.isFavoriteTrack(t)
                );
                if (filtered.length < tracks.length) {
                    displayTracks = filtered;
                    isFiltered = true;
                }
            } else {
                isFiltered = true;
            }
        }

        // Reuse or create overlay
        let overlay = document.getElementById('details-track-menu');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'details-track-menu';
            overlay.className = 'modal-overlay visible';
            document.body.appendChild(overlay);
        } else {
            overlay.classList.add('visible');
        }

        // Generate HTML - Using settings-modal structure
        let toggleAllHtml = '';
        if (isFiltered) {
            const toggleLabel = this._detailsShowAllTracks
                ? `★ ${i18n.t('ShowFavoriteTracksOnly') || 'Show Favorites Only'}`
                : `★ ${i18n.t('ShowAllTracks') || 'Show All Tracks'} (${totalRawTracks.length})`;
            toggleAllHtml = `
                <button class="modal-option-btn details-track-toggle-btn" tabindex="0">
                    <span class="track-option-label">
                        <span class="track-label-text">${toggleLabel}</span>
                    </span>
                </button>
            `;
        }

        const optionsHtml = displayTracks
            .map((track, i) => {
                const isSelected = track.Index === currentIndex;
                const label =
                    track.DisplayTitle || track.Title || track.Language || i18n.t('TrackIndex', [track.Index]);
                let metadataHtml = '';

                // For subtitles, add Type and Location metadata
                if (title.toLowerCase().includes('subtitle') && track.Index !== -1) {
                    const type = (track.Codec || '').toUpperCase();
                    const location = track.IsExternal ? 'EXT' : 'INT';
                    metadataHtml = `
                        <span class="track-badge">${type}</span>
                        <span class="track-badge">${location}</span>
                    `;
                }

                // For version selection, add resolution metadata
                if (title === i18n.t('SelectVersion') && track.Id) {
                    const resolution = track.Height ? `${track.Height}p` : '';

                    if (resolution) {
                        metadataHtml = `
                            <span class="track-badge">${resolution}</span>
                        `;
                    }
                }

                return `
                <button class="modal-option-btn ${isSelected ? 'selected' : ''}" data-index="${track.Index}" tabindex="0">
                    <div class="check-icon">
                        ${detailsIcons.check}
                    </div>
                    <span class="track-option-label">
                        <span class="track-label-text">${label}</span>
                        ${metadataHtml}
                    </span>
                </button>
            `;
            })
            .join('');

        overlay.innerHTML = `
            <div class="settings-modal" role="dialog" aria-modal="true">
                <div class="modal-header">
                    <h2>${title}</h2>
                </div>
                <div class="modal-options">
                    ${optionsHtml}
                    ${toggleAllHtml}
                </div>
                <div class="modal-actions">
                    <button class="modal-action-btn" id="btn-modal-cancel" tabindex="0">${i18n.t('ButtonCancel')}</button>
                </div>
            </div>
        `;

        // Focus management - Register as a new section
        const optionsContainer = overlay.querySelector('.modal-options');
        const actionsContainer = overlay.querySelector('.modal-actions');
        const optionsSection = 'details-track-menu';
        const actionsSection = 'details-track-menu-actions';

        this._isTrackMenuOpen = true;

        // Register the options section
        focusManager.register(optionsSection, optionsContainer, {
            orientation: 'vertical',
            leaveDown: actionsSection,
            leaveUp: actionsSection,
            enterTo: 'active-element',
            defaultElement:
                overlay.querySelector('.modal-option-btn.selected') || overlay.querySelector('.modal-option-btn')
        });

        // Register the actions section (Cancel button)
        focusManager.register(actionsSection, actionsContainer, {
            orientation: 'horizontal',
            leaveUp: optionsSection,
            onMove: (direction) => {
                if (direction === 'down') {
                    focusManager.setActiveSection(optionsSection, true, null, { enterTo: 'first' });
                    return true;
                }
                return false;
            }
        });

        // Set active immediately
        focusManager.setActiveSection(optionsSection);

        // Helper to close menu
        this._closeTrackMenu = () => {
            if (!this._isTrackMenuOpen) return;

            this._isTrackMenuOpen = false;
            overlay.classList.remove('visible');

            // Unregister focus sections
            focusManager.unregister(optionsSection);
            focusManager.unregister(actionsSection);

            // Clean up DOM after animation
            setTimeout(() => {
                if (!this._isTrackMenuOpen) overlay.remove();
            }, 300);

            // Restore focus to previous element specifically
            if (this._prevSection) {
                focusManager.setActiveSection(this._prevSection, false);
            }
            if (this._prevFocus) {
                focusManager.focusElement(this._prevFocus);
            } else {
                focusManager.setActiveSection('details-actions');
            }
        };

        // Click outside to close
        overlay.onclick = (e) => {
            if (e.target === overlay) this._closeTrackMenu();
        };

        // Bind click events for options
        overlay.querySelectorAll('.modal-option-btn:not(.details-track-toggle-btn)').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                // data-index may be a numeric stream index OR a MediaSource GUID string.
                // parseInt on a GUID always returns NaN, so we use the raw string value
                // and only coerce to a number when it is actually numeric.
                const rawIndex = btn.dataset.index;
                const index = /^-?\d+$/.test(rawIndex) ? parseInt(rawIndex, 10) : rawIndex;
                onSelect(index);
                this._closeTrackMenu();
            };
        });

        // Bind toggle all tracks button
        const toggleAllBtn = overlay.querySelector('.details-track-toggle-btn');
        if (toggleAllBtn) {
            toggleAllBtn.onclick = (e) => {
                e.stopPropagation();
                this._detailsShowAllTracks = !this._detailsShowAllTracks;
                this._renderTrackSelectionMenu(title, totalRawTracks, currentIndex, onSelect);
            };
        }

        // Bind cancel button
        overlay.querySelector('#btn-modal-cancel').onclick = (e) => {
            e.stopPropagation();
            this._closeTrackMenu();
        };
    }
};
