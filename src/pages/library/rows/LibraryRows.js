import { focusManager } from '../../../ui/FocusManager.js';
import { layoutManager } from '../../../ui/LayoutManager.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { i18n } from '../../../utils/i18n.js';
import { rowTrack } from '../../browse/shared/BrowseRow.js';

export const LibraryRows = {
    // Genre grids and virtual tracks both live in the rows container.
    _usesLibraryRows() {
        const view = this.state.viewType;
        return view === 'Genres' || view === 'MusicGenres' || view === 'Suggestions' || view === 'Upcoming';
    },

    _renderHorizontalRows(rows) {
        const grid = this.$('#library-grid');
        const pagination = this.$('#library-pagination');
        const emptyState = this.$('#empty-state');

        // Hide standard grid/pagination for horizontal row views
        if (grid) grid.style.display = 'none';
        if (pagination) pagination.style.display = 'none';
        if (emptyState) emptyState.classList.add('hidden');

        // Check/Create rows container
        let container = this.$('#library-rows');
        if (!container) {
            container = document.createElement('div');
            container.id = 'library-rows';
            container.className = 'library-rows-container';
            // Insert before grid
            if (grid && grid.parentNode) {
                grid.parentNode.insertBefore(container, grid);
            }
        } else {
            container.innerHTML = '';
            container.style.display = 'flex';
            container.style.flexDirection = 'column';
        }

        if (!container) return;

        // Handle empty state
        if (!rows || rows.length === 0) {
            if (emptyState) {
                emptyState.classList.remove('hidden');

                const btnReset = this.$('#btn-reset-filters');
                const isUpcoming = this.state.viewType === 'Upcoming';
                const isSuggestions = this.state.viewType === 'Suggestions';

                // Hide reset button for views where standard filters don't apply
                if (btnReset) {
                    if (isUpcoming || isSuggestions) {
                        btnReset.style.display = 'none';
                        this.$('#count-indicator').textContent = i18n.t('NoItemsFound'); // Better message
                    } else {
                        btnReset.style.display = '';
                        // Only register focus if the button is visible
                        focusManager.register('empty-state-btn', btnReset, {
                            leaveUp: 'library-tabs',
                            leaveLeft: 'sidebar'
                        });
                        focusManager.setActiveSection('empty-state-btn');
                        return;
                    }
                }

                // If button is hidden (Upcoming/Suggestions), we need to set focus somewhere valid
                // Try focusing the active tab
                const activeTab = this.$(`.tab-btn[data-type="${this.state.viewType}"]`);
                if (activeTab) {
                    focusManager.setActiveSection('library-tabs');
                    activeTab.focus();
                } else {
                    focusManager.setActiveSection('sidebar');
                }
            }
            return;
        }

        // Determine navigation target for the first row
        // For horizontal views like Suggestions/Upcoming, controls/picker are hidden,
        // so we navigate straight back to the tabs.
        // NOTE: Genres uses grid layout with focusable headers, so it goes through controls.
        const isHorizontalLayout = this.state.viewType === 'Suggestions' || this.state.viewType === 'Upcoming';
        const isGenresView = this.state.viewType === 'Genres' || this.state.viewType === 'MusicGenres';
        const nextUpTarget = this._isSubView()
            ? null
            : isHorizontalLayout || isGenresView
              ? 'library-tabs'
              : 'library-controls';

        rows.forEach((row, rowIndex) => {
            const headerId = `header-${rowIndex}`;
            const listId = `list-${rowIndex}`;
            const rowId = `row-${rowIndex}`;

            const section = document.createElement('div');
            section.className = 'library-row media-row'; // media-row for FocusManager scroll detection
            section.id = rowId; // Ensure DOM carries the focus section ID
            section.dataset.index = rowIndex;
            section.dataset.genreId = row.genreId || '';

            // Focusable Header (clickable to navigate to genre page)
            // Only make focusable if it's actionable (has genreId)
            const isActionable = !!row.genreId;
            const headerHtml = isActionable
                ? `
                <div class="library-row-header" id="${headerId}">
                    <button class="header-focusable" tabindex="0" id="${row.genreId}" data-genre-id="${row.genreId}">
                        <span class="header-title">${row.title}</span>
                        <i class="fa-solid fa-chevron-right header-arrow"></i>
                    </button>
                </div>
            `
                : `
                 <div class="library-row-header" id="${headerId}">
                    <div class="header-static">
                        <span class="header-title">${row.title}</span>
                    </div>
                </div>
            `;

            // Use row-items (horizontal scroll) for Upcoming/Suggestions, genre-grid-items (grid) for Genres
            const isHorizontalRow = this.state.viewType === 'Upcoming' || this.state.viewType === 'Suggestions';

            // Grid Items (Max 12)
            const displayItems = (row.items || []).slice(0, 12);
            let contentHtml = '';

            if (displayItems.length > 0) {
                contentHtml = displayItems
                    .map((item) =>
                        // -----------------------------------------------------
                        // Static/Grid Card Rendering
                        // -----------------------------------------------------
                        // If this is a static vertical sub-grid (like a Genre list
                        // under the Genres tab), we set 'isGrid: true' (which is
                        // !isHorizontalRow) so cards render safely without
                        // expanding transitions. For horizontal slider rows
                        // (Upcoming/Suggestions), we leave 'isGrid: false' so they
                        // can expand beautifully.
                        // -----------------------------------------------------
                        CardRenderer.createCardHtml(item, {
                            isLandscape: row.isLandscape || false,
                            type: row.cardType || 'poster',
                            contextType: row.contextType || null,
                            isGrid: !isHorizontalRow
                        })
                    )
                    .join('');
            } else {
                contentHtml = '<div class="empty-msg">No items</div>';
            }

            let virtualRow = null;

            if (isHorizontalRow) {
                section.innerHTML = `
                    ${headerHtml}
                    ${rowTrack(listId, '                    ')}
                `;
            } else {
                this._renderGenreGrid(section, headerHtml, listId, contentHtml);
            }

            container.appendChild(section);

            if (isHorizontalRow) {
                virtualRow = this._mountLibraryVirtualRow(section, row, rowIndex, displayItems);
            }

            // Lazy Load Images
            lazyLoader.observe(section);

            // Register SINGLE section for entire row (header + grid)
            // This prevents section-change scroll logic from causing inconsistencies
            // Simplify selector for Upcoming which has no headers
            const selector = this.state.viewType === 'Upcoming' ? '.media-card' : '.header-focusable, .media-card';
            // Use horizontal orientation for Upcoming/Suggestions, grid for Genres
            const orientation = isHorizontalRow ? 'horizontal' : 'grid';

            const onMoveHandler = isHorizontalRow
                ? (direction) => this._moveInLibraryRow(virtualRow, direction)
                : (direction, card) => this._moveInGenreGrid(section, direction, card);

            this.registerFocusSection(rowId, section, {
                orientation: orientation,
                columns: 6, // Only used for grid orientation
                // Navigation between rows
                leaveUp: rowIndex === 0 ? nextUpTarget : `row-${rowIndex - 1}`,
                leaveDown: rowIndex < rows.length - 1 ? `row-${rowIndex + 1}` : 'library-pagination',
                leaveLeft: 'sidebar',
                // Select both header button and media cards as focusable
                selector: selector,
                scrollOffsetTop: 50, // Ultra-tight top alignment
                enterTo: null, // Allow spatial entry (don't force header)
                onMove: onMoveHandler,
                onEnter:
                    isHorizontalRow && virtualRow
                        ? (fromElement, options) => {
                              if (
                                  fromElement &&
                                  options &&
                                  (options.direction === 'up' || options.direction === 'down')
                              ) {
                                  virtualRow._updateWindow(virtualRow.currentIndex);
                                  return virtualRow.domNodes.get(virtualRow.currentIndex);
                              }
                              return null;
                          }
                        : null,
                onRestoreIndex:
                    isHorizontalRow && virtualRow
                        ? (index) => {
                              return virtualRow.focusByIndex(index);
                          }
                        : null
            });
        });

        // Update Alpha Picker for rows layout
        if (rows.length > 0) {
            const isRightPosRows = layoutManager.getAlphaPickerPosition() === 'right';
            if (isRightPosRows) {
                this.registerFocusSection('alpha-picker', this.$('#alpha-picker'), {
                    orientation: 'vertical',
                    leaveUp: this._isSubView() ? null : 'library-controls',
                    leaveDown: null,
                    leaveLeft: 'row-0',
                    leaveRight: null,
                    enterTo: 'active-element'
                });
            } else {
                this.registerFocusSection('alpha-picker', this.$('#alpha-picker'), {
                    orientation: 'horizontal',
                    leaveUp: this._isSubView() ? null : 'library-controls',
                    leaveDown: 'row-0',
                    leaveLeft: 'sidebar',
                    leaveRight: null,
                    enterTo: 'active-element'
                });
            }

            // Update library-controls to point to first row
            this.registerFocusSection('library-controls', this.$('#library-controls'), {
                orientation: 'horizontal',
                leaveUp: this._isSubView() ? null : 'library-tabs',
                leaveDown: 'row-0', // Direct to first row for Genres view
                leaveLeft: 'sidebar',
                leaveRight: isRightPosRows ? 'alpha-picker' : null,
                selector: 'button'
            });

            // Update library-tabs to point to first row directly when controls hidden
            this.registerFocusSection('library-tabs', this.$('#library-tabs'), {
                orientation: 'horizontal',
                leaveUp: null,
                leaveDown: 'row-0', // Direct to first row
                leaveLeft: 'sidebar',
                enterTo: 'active-element',
                selector: '.tab-btn'
            });
        }

        // Finalize Lazy Loading
        lazyLoader.observe(container);

        // CRITICAL: Use requestAnimationFrame to ensure DOM is painted before focus cache is built
        // This fixes issues where offsetParent is null because the browser hasn't painted yet
        requestAnimationFrame(() => {
            rows.forEach((_, rowIndex) => {
                focusManager.invalidateCache(`row-${rowIndex}`);
            });
        });
    }
};
