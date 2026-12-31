import { api } from '../../../api/index.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { RichMetadataTable } from '../../../components/RichMetadataTable.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';
import { storage } from '../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const RichMetadata = {
    _renderRichMetadata() {
        // Retrieve setting to customize rich metadata fields display.
        // Defaults to 'genres-studios-writers' to show key creators and studios while keeping layout lean.
        // Falls back to backward-compatible hideRichMetadata if new setting is not set.
        const richMetadataStyle =
            storage.getItem('pref:richMetadataStyle') ||
            (storage.getItem('pref:hideRichMetadata') === 'true' ? 'none' : 'genres-studios-writers');
        const isHidden = richMetadataStyle === 'none';
        let container = this.$('#rich-meta');
        const containerWrapper = this.$('#rich-meta-container');

        if (isHidden) {
            if (container) container.innerHTML = '';
            if (containerWrapper) containerWrapper.classList.add('hidden');
            return;
        }

        const item = this._item;
        const htmlParts = [];

        // Genres (Prefer GenreItems for IDs, but fallback to Name strings)
        const genres = item.GenreItems && item.GenreItems.length > 0 ? item.GenreItems : item.Genres;

        // Fallback to Album Genres for Audio items if they have none
        if ((!genres || genres.length === 0) && item.Type === 'Audio' && item.AlbumId) {
            // Check if we already faked/cached album genres to prevent infinite loop
            if (!item._hasAlbumGenresFetched) {
                // Fire and forget fetch
                api.getItem(item.AlbumId)
                    .then((album) => {
                        item._hasAlbumGenresFetched = true;
                        if (album.GenreItems?.length > 0 || album.Genres?.length > 0) {
                            log.info('Inheriting Genres from Album metadata...');
                            item.GenreItems = album.GenreItems;
                            item.Genres = album.Genres;
                            // Re-render metadata section
                            this._renderRichMetadata();
                        }
                    })
                    .catch((err) => log.warn('Failed to fetch album genres for fallback', err));
            }
        }

        if (genres && genres.length > 0) {
            htmlParts.push(RichMetadataTable.createChipRow('Genres', genres));
        }

        // Directors (shown in 'all', 'genres-studios-writers', or 'genres-writers')
        // Key creative leads; preserved when hiding tags/studios to maintain rich metadata hierarchy.
        if (
            richMetadataStyle === 'all' ||
            richMetadataStyle === 'genres-studios-writers' ||
            richMetadataStyle === 'genres-writers'
        ) {
            const directors = (item.People || []).filter((p) => p.Type === 'Director');
            if (directors.length > 0) {
                htmlParts.push(RichMetadataTable.createChipRow('Directors', directors));
            }
        }

        // Writers (shown in 'all', 'genres-studios-writers', or 'genres-writers')
        if (
            richMetadataStyle === 'all' ||
            richMetadataStyle === 'genres-studios-writers' ||
            richMetadataStyle === 'genres-writers'
        ) {
            const writers = (item.People || []).filter((p) => p.Type === 'Writer');
            if (writers.length > 0) {
                htmlParts.push(RichMetadataTable.createChipRow('Writers', writers));
            }
        }

        // Studios (shown in 'all' or 'genres-studios-writers')
        if (richMetadataStyle === 'all' || richMetadataStyle === 'genres-studios-writers') {
            if (item.Studios && item.Studios.length > 0) {
                htmlParts.push(RichMetadataTable.createChipRow('Studios', item.Studios));
            }
        }

        // Tags (only shown in 'all')
        if (richMetadataStyle === 'all') {
            if (item.Tags && item.Tags.length > 0) {
                htmlParts.push(RichMetadataTable.createChipRow('Tags', item.Tags));
            }
        }

        // Photo EXIF Data (only shown in 'all')
        if (item.Type === 'Photo' && richMetadataStyle === 'all') {
            const esc = (str) =>
                String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

            let dateStr = '';
            if (item.DateCreated) {
                try {
                    dateStr = new Date(item.DateCreated).toLocaleDateString();
                } catch (_) {
                    dateStr = item.DateCreated;
                }
            } else if (item.ProductionYear) {
                dateStr = String(item.ProductionYear);
            }

            const camera = [item.CameraMake, item.CameraModel].filter(Boolean).join(' ');
            const aperture = item.Aperture ? `f/${item.Aperture}` : null;
            let exposure = null;
            if (item.ExposureTime) {
                exposure =
                    item.ExposureTime < 1 ? `1/${Math.round(1 / item.ExposureTime)} s` : `${item.ExposureTime} s`;
            }
            const focal = item.FocalLength ? `${item.FocalLength} mm` : null;
            const altitude = item.Altitude != null ? `${Math.round(item.Altitude)} m` : null;

            htmlParts.push(RichMetadataTable.createTextRow(i18n.t('ExifDate') || 'Date', esc(dateStr)));
            htmlParts.push(RichMetadataTable.createTextRow(i18n.t('ExifCamera') || 'Camera', esc(camera)));
            htmlParts.push(RichMetadataTable.createTextRow(i18n.t('ExifAperture') || 'Aperture', aperture));
            htmlParts.push(RichMetadataTable.createTextRow(i18n.t('ExifExposure') || 'Exposure', exposure));
            htmlParts.push(RichMetadataTable.createTextRow(i18n.t('ExifFocalLength') || 'Focal Length', focal));
            htmlParts.push(RichMetadataTable.createTextRow(i18n.t('ExifAltitude') || 'Altitude', altitude));
        }

        container = this.$('#rich-meta');
        if (container) {
            // Auto-deactivate trap mode if rich metadata was previously active to avoid orphaned traps
            if (this._isRichMetaActive) {
                this._deactivateRichMeta();
            }

            container.innerHTML = htmlParts.join('');

            // Make container focusable as a single unit
            if (htmlParts.length > 0) {
                container.setAttribute('tabindex', '0');
                container.classList.add('focusable');

                // Bind Click AND Keydown (Enter) to activate "Trap Mode"
                const activateHandler = (e) => {
                    // Only Enter (13) if key event
                    if (e.type === 'keydown' && e.keyCode !== 13) return;

                    // Prevent bubbling if clicking internal chips already valid
                    if (e.target.classList.contains('meta-chip') && this._isRichMetaActive) {
                        return;
                    }

                    e.preventDefault();
                    e.stopPropagation();
                    this._activateRichMeta();
                };

                // Both click and Enter key activate the trap mode
                container.onclick = activateHandler;
                container.onkeydown = activateHandler;

                // Register Focus Section
                // Restrict section target specifically to the table container element (#rich-meta)
                // so FocusManager returns the focusable unit in O(1) without querying or filtering child chips
                const upwardLink =
                    this._getPreviousVisibleSection('details-rich-meta')?.targetName || 'details-actions';
                const nextSection = this._getNextVisibleSection('details-rich-meta');
                const leaveDownTarget = nextSection ? nextSection.targetName : null;

                this.registerFocusSection('details-rich-meta', this.$('#rich-meta-container'), {
                    orientation: 'vertical',
                    selector: '#rich-meta',
                    leaveUp: upwardLink,
                    leaveDown: leaveDownTarget,
                    leaveLeft: 'sidebar',
                    enterTo: 'first'
                });

                // Update upward link
                this._updateLeaveDown(upwardLink, 'details-rich-meta');
            }
        }
    },

    _activateRichMeta() {
        if (this._isRichMetaActive) return;

        const container = this.$('#rich-meta'); // The Table
        if (!container) return;

        this._isRichMetaActive = true;
        container.classList.add('active-table');

        // Enable chips
        const chips = container.querySelectorAll('.meta-chip');
        chips.forEach((chip) => chip.setAttribute('tabindex', '0'));

        // Disable container from auto-focus
        container.setAttribute('tabindex', '-1');

        // Async focus shift to ensure attributes apply
        requestAnimationFrame(() => {
            // Re-query chips to be sure
            const validChips = container.querySelectorAll('.meta-chip');
            if (validChips.length === 0) {
                log.error('RichMeta: No chips found after render, reverting');
                this._deactivateRichMeta();
                return;
            }

            // Bind navigation handlers to each chip
            validChips.forEach((chip) => {
                // Click handler
                chip.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this._deactivateRichMeta();
                    this._handleMetaClick(chip);
                };

                // Enter key handler
                chip.onkeydown = (e) => {
                    if (e.keyCode === 13) {
                        // Enter
                        e.preventDefault();
                        e.stopPropagation();
                        this._deactivateRichMeta();
                        this._handleMetaClick(chip);
                    }
                };
            });

            // Push focus trap with specific chip selector
            focusManager.pushTrap(container, {
                selector: '.meta-chip',
                orientation: 'grid'
            });

            // Force focus
            focusManager.focusElement(validChips[0]);
        });
    },

    _deactivateRichMeta() {
        if (!this._isRichMetaActive) return;

        const container = this.$('#rich-meta');
        if (!container) return;

        this._isRichMetaActive = false;
        container.classList.remove('active-table');

        // Disable chips
        const chips = container.querySelectorAll('.meta-chip');
        chips.forEach((chip) => chip.setAttribute('tabindex', '-1'));

        // Pop trap (Restores focus to previous element = container)
        focusManager.popTrap();

        // Restore container visibility
        container.setAttribute('tabindex', '0');

        // Ensure focus is on container (redundant but safe)
        focusManager.focusElement(container);
    }
};
