import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { storage } from '../../../utils/StorageService.js';
import { log } from '../LibraryConfig.js';

export const ViewModeModal = {
    /**
     * Open the view mode picker modal.
     * Not available for subviews or forced-landscape viewTypes.
     */
    _handleViewMode() {
        // View mode picker has no meaning for horizontal row layouts or special tabs
        const isHorizontalLayout = this._usesLibraryRows();

        if (isHorizontalLayout) return;
        this._renderViewModeModal();
    },

    _renderViewModeModal() {
        const overlay = this.$('#modal-overlay');
        if (!overlay) return;

        // Save focus context so we can restore it on close
        this._prevFocus = focusManager.getFocused();
        this._prevSection = focusManager.getActiveSection();

        // Check if current tab defaults to landscape layout (Episodes, Home Videos, Photos, etc.)
        const isLandscape =
            this.state.viewType === 'Episodes' ||
            this.state.viewType === 'Upcoming' ||
            this.state.viewType === 'Networks' ||
            this.state.libraryInfo?.CollectionType === 'musicvideos' ||
            this.state.libraryInfo?.CollectionType === 'homevideos' ||
            this.state.libraryInfo?.CollectionType === 'photos';

        const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';

        // Pre-select the currently active view mode
        const current = this.state.viewMode || (isLandscape ? 'thumb' : 'poster');
        let tempMode = current;
        let tempGridMode = this.state.gridMode;

        // Grid column options available for each view mode layout
        const colOptionsMap = {
            poster: [4, 5, 6, 7],
            // Small poster density: 8, 9 (default), 10, or 12 cards per row
            'small-poster': [8, 9, 10, 12],
            thumb: [3, 4, 5, 6],
            banner: [2, 3, 4, 5]
        };

        // Determine initial column count: check saved preference for this specific mode first,
        // otherwise default to standard column count for this mode.
        const defaultInitialCols = this._getDefaultColumnsForMode(tempMode);
        const isTabSpecific = Boolean(this.state.viewType && this.state.viewType !== 'Items');
        const initialTabColsKey = isTabSpecific
            ? `pref:library:gridColumns:${this.state.libraryId}:${this.state.viewType}:${tempMode}`
            : null;
        const initialColsKey = isSeerr
            ? `pref:seerr:gridColumns:${tempMode}`
            : `pref:library:gridColumns:${this.state.libraryId}:${tempMode}`;
        const initialSavedCols = parseInt(
            (initialTabColsKey && storage.getItem(initialTabColsKey)) || storage.getItem(initialColsKey),
            10
        );
        const validInitialOpts = colOptionsMap[tempMode] || [];

        let tempColumns;
        if (validInitialOpts.includes(initialSavedCols)) {
            tempColumns = initialSavedCols;
        } else if (
            validInitialOpts.includes(this.state.gridColumns) &&
            this.state.viewMode === tempMode &&
            !isLandscape
        ) {
            tempColumns = this.state.gridColumns;
        } else {
            tempColumns = defaultInitialCols;
        }

        const getColumnsHtml = (mode, currentVal) => {
            const opts = colOptionsMap[mode] || [];
            return opts
                .map(
                    (c) => `
                <button class="tab-btn column-option-btn ${c === currentVal ? 'active' : ''}" data-cols="${c}" tabindex="0">
                    ${c} ${i18n.t('Items') || 'Items'}
                </button>
            `
                )
                .join('');
        };

        const allModes = [
            {
                value: 'poster',
                label: 'ViewModePoster',
                fallback: 'Poster',
                icon: `<svg viewBox="0 0 24 24" fill="none" class="vm-icon" stroke="currentColor" stroke-width="1.8">
                    <rect x="2" y="2" width="9" height="12" rx="1"/>
                    <rect x="13" y="2" width="9" height="12" rx="1"/>
                    <rect x="2" y="16" width="9" height="6" rx="1" opacity="0.4"/>
                    <rect x="13" y="16" width="9" height="6" rx="1" opacity="0.4"/>
                </svg>`
            },
            {
                value: 'small-poster',
                label: 'ViewModeSmallPoster',
                fallback: 'Small',
                icon: `<svg viewBox="0 0 24 24" fill="none" class="vm-icon" stroke="currentColor" stroke-width="1.8">
                    <rect x="3" y="4" width="5" height="7" rx="1"/>
                    <rect x="9.5" y="4" width="5" height="7" rx="1"/>
                    <rect x="16" y="4" width="5" height="7" rx="1"/>
                    <rect x="3" y="13" width="5" height="7" rx="1"/>
                    <rect x="9.5" y="13" width="5" height="7" rx="1"/>
                    <rect x="16" y="13" width="5" height="7" rx="1"/>
                </svg>`
            },
            {
                value: 'thumb',
                label: 'ViewModeThumb',
                fallback: 'Thumbs',
                icon: `<svg viewBox="0 0 24 24" fill="none" class="vm-icon" stroke="currentColor" stroke-width="1.8">
                    <rect x="2" y="3" width="20" height="11" rx="1"/>
                    <rect x="2" y="16" width="20" height="6" rx="1" opacity="0.4"/>
                </svg>`
            },
            {
                value: 'banner',
                label: 'ViewModeBanner',
                fallback: 'Banner',
                icon: `<svg viewBox="0 0 24 24" fill="none" class="vm-icon" stroke="currentColor" stroke-width="1.8">
                    <rect x="2" y="3" width="20" height="5" rx="1"/>
                    <rect x="2" y="10" width="20" height="5" rx="1"/>
                    <rect x="2" y="17" width="20" height="5" rx="1"/>
                </svg>`
            },
            {
                value: 'list',
                label: 'ViewModeList',
                fallback: 'List',
                icon: `<svg viewBox="0 0 24 24" fill="none" class="vm-icon" stroke="currentColor" stroke-width="1.8">
                    <rect x="7" y="3" width="15" height="4" rx="1"/>
                    <rect x="7" y="10" width="15" height="4" rx="1"/>
                    <rect x="7" y="17" width="15" height="4" rx="1"/>
                    <rect x="2" y="3" width="3.5" height="4" rx="0.5"/>
                    <rect x="2" y="10" width="3.5" height="4" rx="0.5"/>
                    <rect x="2" y="17" width="3.5" height="4" rx="0.5"/>
                </svg>`
            }
        ];

        // For Seerr discovery, limit view mode options to Poster and Small Poster
        const modes = isSeerr ? allModes.filter((m) => m.value === 'poster' || m.value === 'small-poster') : allModes;

        const updateModalUI = () => {
            const hasGridOptions = tempMode !== 'list';
            const secGridMode = overlay.querySelector('#section-grid-mode');
            const secCols = overlay.querySelector('#section-columns');

            if (secGridMode) secGridMode.style.display = hasGridOptions ? 'block' : 'none';

            if (secCols) {
                if (hasGridOptions && tempGridMode === 'dynamic') {
                    secCols.style.display = 'block';
                    const colsContainer = overlay.querySelector('#columns-options');
                    if (colsContainer) {
                        colsContainer.innerHTML = getColumnsHtml(tempMode, tempColumns);

                        // Bind events on new column buttons
                        colsContainer.querySelectorAll('.column-option-btn').forEach((btn) => {
                            btn.addEventListener('click', () => {
                                tempColumns = parseInt(btn.dataset.cols, 10);
                                colsContainer.querySelectorAll('.column-option-btn').forEach((b) => {
                                    b.classList.toggle('active', parseInt(b.dataset.cols, 10) === tempColumns);
                                });
                            });
                        });
                    }
                } else {
                    secCols.style.display = 'none';
                }
            }

            // Re-register focus sections as size/visibility changed
            registerFocusSections();
        };

        const registerFocusSections = () => {
            this.registerFocusSection('view-mode-options', overlay.querySelector('#view-mode-options'), {
                orientation: 'horizontal',
                leaveDown: tempMode !== 'list' ? 'grid-mode-options' : 'vm-actions',
                leaveUp: 'vm-actions',
                selector: '.view-mode-option-btn',
                enterTo: 'active-element'
            });

            if (tempMode !== 'list') {
                this.registerFocusSection('grid-mode-options', overlay.querySelector('#grid-mode-options'), {
                    orientation: 'horizontal',
                    leaveUp: 'view-mode-options',
                    leaveDown: tempGridMode === 'dynamic' ? 'columns-options' : 'vm-actions',
                    selector: '.grid-mode-btn',
                    enterTo: 'active-element'
                });

                if (tempGridMode === 'dynamic') {
                    this.registerFocusSection('columns-options', overlay.querySelector('#columns-options'), {
                        orientation: 'horizontal',
                        leaveUp: 'grid-mode-options',
                        leaveDown: 'vm-actions',
                        selector: '.column-option-btn',
                        enterTo: 'active-element'
                    });
                }
            }

            this.registerFocusSection('vm-actions', overlay.querySelector('#vm-actions'), {
                orientation: 'horizontal',
                leaveUp:
                    tempMode === 'list'
                        ? 'view-mode-options'
                        : tempGridMode === 'dynamic'
                          ? 'columns-options'
                          : 'grid-mode-options',
                selector: 'button'
            });
        };

        overlay.innerHTML = `
            <div class="library-modal view-mode-modal" style="width: 800px; max-width: 90%; max-height: 85vh; padding: 30px;">
                <h2 class="modal-title" style="margin-bottom: 20px;">${i18n.t('ViewMode')}</h2>
                
                <!-- Layout Style Category Section -->
                <div class="view-mode-section" style="margin-bottom: 25px;">
                    <h3 class="section-subtitle" style="font-size: 1.2rem; opacity: 0.7; margin-bottom: 12px;">Layout Style</h3>
                    <div class="view-mode-options" id="view-mode-options" style="display: flex; margin-bottom: 10px;">
                        ${modes
                            .map(
                                (m) => `
                            <button class="view-mode-option-btn ${m.value === tempMode ? 'selected' : ''}"
                                    data-mode="${m.value}"
                                    tabindex="0">
                                <span class="vm-icon-wrap">${m.icon}</span>
                                <span class="vm-label">${i18n.t(m.label)}</span>
                            </button>
                        `
                            )
                            .join('')}
                    </div>
                </div>

                <!-- Grid Mode Toggle (Static vs Dynamic) -->
                <div class="view-mode-section" id="section-grid-mode" style="margin-bottom: 25px; display: ${tempMode !== 'list' ? 'block' : 'none'};">
                    <h3 class="section-subtitle" style="font-size: 1.2rem; opacity: 0.7; margin-bottom: 12px;">Sizing Mode</h3>
                    <div class="grid-mode-options" id="grid-mode-options" style="display: flex; margin-bottom: 10px;">
                        <button class="tab-btn grid-mode-btn ${tempGridMode === 'static' ? 'active' : ''}" data-gmode="static" tabindex="0">Static Columns</button>
                        <button class="tab-btn grid-mode-btn ${tempGridMode === 'dynamic' ? 'active' : ''}" data-gmode="dynamic" tabindex="0">Dynamic Columns</button>
                    </div>
                </div>

                <!-- Dynamic Columns Options Selector -->
                <div class="view-mode-section" id="section-columns" style="margin-bottom: 25px; display: ${tempMode !== 'list' && tempGridMode === 'dynamic' ? 'block' : 'none'};">
                    <h3 class="section-subtitle" style="font-size: 1.2rem; opacity: 0.7; margin-bottom: 12px;">Items Per Row</h3>
                    <div class="columns-options" id="columns-options" style="display: flex; margin-bottom: 10px;">
                        <!-- Generated Dynamically -->
                    </div>
                </div>

                <div class="modal-actions-library" id="vm-actions" style="margin-top: 30px;">
                    <button class="modal-action-btn close" id="btn-vm-close">${i18n.t('ButtonClose')}</button>
                    <button class="modal-action-btn apply" id="btn-vm-apply" !important;">${i18n.t('ButtonApply') || 'Apply'}</button>
                </div>
            </div>
        `;

        overlay.classList.remove('hidden');
        overlay.classList.add('visible');
        overlay.setAttribute('aria-hidden', 'false');

        // Style/Mode Button Listeners
        overlay.querySelectorAll('.view-mode-option-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                tempMode = btn.dataset.mode;
                overlay.querySelectorAll('.view-mode-option-btn').forEach((b) => {
                    b.classList.toggle('selected', b.dataset.mode === tempMode);
                });

                // When switching layout styles, load this mode's saved column preference
                // if valid, or fall back to the exact default column count for this mode.
                const defaultCols = this._getDefaultColumnsForMode(tempMode);
                const colsKey = isSeerr
                    ? `pref:seerr:gridColumns:${tempMode}`
                    : `pref:library:gridColumns:${this.state.libraryId}:${tempMode}`;
                const savedCols = parseInt(storage.getItem(colsKey), 10);
                const validOpts = colOptionsMap[tempMode] || [];

                if (validOpts.includes(savedCols)) {
                    tempColumns = savedCols;
                } else {
                    tempColumns = defaultCols;
                }

                updateModalUI();
            });
        });

        overlay.querySelectorAll('.grid-mode-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                tempGridMode = btn.dataset.gmode;
                overlay.querySelectorAll('.grid-mode-btn').forEach((b) => {
                    b.classList.toggle('active', b.dataset.gmode === tempGridMode);
                });
                updateModalUI();
            });
        });

        // Initialize UI
        updateModalUI();

        // Close / Apply Buttons
        this.$('#btn-vm-close')?.addEventListener('click', () => this._closeModal());

        this.$('#btn-vm-apply')?.addEventListener('click', () => {
            // Apply all states
            this.state.viewMode = tempMode;
            this.state.gridMode = tempGridMode;
            this.state.gridColumns = tempColumns;

            // Persist to local storage
            if (isSeerr) {
                storage.setItem('pref:seerr:viewMode', tempMode);
                storage.setItem('pref:seerr:gridMode', tempGridMode);
                storage.setItem(`pref:seerr:gridColumns:${tempMode}`, tempColumns);
            } else {
                /*
                 * ============================================================
                 * Scoped Preference Persistence
                 * ============================================================
                 * Store tab-specific layout preferences when on dedicated sub-tabs
                 * (e.g. Episodes, Photos, Videos) so top-level tabs retain their mode.
                 * ============================================================
                 */
                const isTabSpecific = Boolean(this.state.viewType && this.state.viewType !== 'Items');
                const viewModeKey = isTabSpecific
                    ? `pref:library:viewMode:${this.state.libraryId}:${this.state.viewType}`
                    : `pref:library:viewMode:${this.state.libraryId}`;
                const gridModeKey = isTabSpecific
                    ? `pref:library:gridMode:${this.state.libraryId}:${this.state.viewType}`
                    : `pref:library:gridMode:${this.state.libraryId}`;
                const colsKey = isTabSpecific
                    ? `pref:library:gridColumns:${this.state.libraryId}:${this.state.viewType}:${tempMode}`
                    : `pref:library:gridColumns:${this.state.libraryId}:${tempMode}`;

                storage.setItem(viewModeKey, tempMode);
                storage.setItem(gridModeKey, tempGridMode);
                storage.setItem(colsKey, tempColumns);
            }

            // Re-fetch items with the aligned limit for the new column count,
            // so every row renders full (no partial last row).
            this.state.startIndex = 0;
            this._closeModal();
            this._loadItems();

            log.info(
                `[ViewMode] Applied configuration: Mode=${tempMode}, Grid=${tempGridMode}, Columns=${tempColumns}`
            );
        });

        // Set initial focus to Style Row
        setTimeout(() => {
            const selected =
                overlay.querySelector('.view-mode-option-btn.selected') ||
                overlay.querySelector('.view-mode-option-btn');
            if (selected) focusManager.focusElement(selected);
        }, 50);
    }
};
