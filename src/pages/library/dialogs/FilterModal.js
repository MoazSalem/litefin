import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { state } from '../../../core/StateManager.js';
import { storage } from '../../../utils/StorageService.js';

export const FilterModal = {
    _renderFilterModal(data) {
        const overlay = this.$('#modal-overlay');
        if (!overlay) return;

        // Store focus context
        this._prevFocus = focusManager.getFocused();
        this._prevSection = focusManager.getActiveSection();

        const validSections = this._buildFilterSections(data);

        // Active Category State (Default to first)
        let activeSectionId = this.state.activeFilterSection || validSections[0].id;
        // Ensure active section is valid
        if (!validSections.find((s) => s.id === activeSectionId)) {
            activeSectionId = validSections[0].id;
        }

        // Render HTML Structure
        const html = `
            <div class="library-modal filter-modal split-view">
                <h2 class="modal-title" data-i18n="Filters">${i18n.t('Filters')}</h2>
                <div class="filter-split-container">
                    <!-- Left Sidebar -->
                    <div class="filter-sidebar" id="filter-sidebar">
                        ${validSections
                            .map(
                                (s) => `
                            <button class="filter-category-btn ${s.id === activeSectionId ? 'active' : ''}" 
                                    data-id="${s.id}" tabindex="0"
                                    data-i18n="${s.title}">
                                ${i18n.t(s.title)}
                            </button>
                        `
                            )
                            .join('')}
                    </div>

                    <!-- Right Main Content -->
                    <div class="filter-main" id="filter-main">
                        <!-- Items rendered dynamically -->
                    </div>
                </div>

                <div class="modal-actions-library">
                    <button class="modal-action-btn clear" id="btn-filter-clear" data-i18n="ButtonClear">${i18n.t('ButtonClear')}</button>
                    <button class="modal-action-btn close" id="btn-filter-close" data-i18n="ButtonClose">${i18n.t('ButtonClose')}</button>
                    <button class="modal-action-btn apply" id="btn-filter-apply" data-i18n="ButtonApply">${i18n.t('ButtonApply')}</button>
                </div>
            </div>
        `;

        overlay.innerHTML = html;
        overlay.classList.remove('hidden');
        overlay.classList.add('visible');
        overlay.setAttribute('aria-hidden', 'false');

        const renderItems = this._createFilterItemRenderer(overlay, validSections);

        // item toggle logic
        const handleItemToggle = (btn) => {
            const key = btn.dataset.key;
            const val = btn.dataset.value;
            const type = btn.dataset.type;
            const isSelected = btn.classList.contains('selected');

            if (isSelected) btn.classList.remove('selected');
            else btn.classList.add('selected');

            // State Updates (Same as before)
            if (type === 'boolean') {
                if (key === 'IsSD') {
                    if (!isSelected) this.state.filters['IsHD'] = false;
                    else delete this.state.filters['IsHD'];
                } else {
                    if (!isSelected) this.state.filters[key] = true;
                    else delete this.state.filters[key];
                    if (key === 'IsPlayed' && !isSelected) delete this.state.filters['IsUnplayed'];
                    if (key === 'IsUnplayed' && !isSelected) delete this.state.filters['IsPlayed'];
                }
            } else {
                const section = validSections.find((s) => s.itemKey === key || s.id === this.state.activeFilterSection);
                const sep = section?.separator || (key === 'language' || key === 'certification' ? '|' : ',');
                // Split existing stored selections handling either pipe or comma delimiters
                let current = this.state.filters[key]
                    ? this.state.filters[key]
                          .split(/[|,]/)
                          .map((s) => s.trim())
                          .filter(Boolean)
                    : [];
                if (!isSelected) current.push(val);
                else current = current.filter((v) => v !== val);

                if (current.length > 0) this.state.filters[key] = current.join(sep);
                else delete this.state.filters[key];
            }

            // Refresh checks if needed (mutually exclusive)
            if (key === 'IsPlayed' || key === 'IsUnplayed') {
                renderItems(this.state.activeFilterSection, {
                    restoreFocus: { key, value: val }
                });
            }
        };

        // Verify initial render
        renderItems(activeSectionId);

        // Events: Sidebar Focus/Click
        overlay.querySelectorAll('.filter-category-btn').forEach((btn) => {
            const selectCategory = () => {
                const id = btn.dataset.id;
                if (this.state.activeFilterSection !== id) {
                    renderItems(id);
                }
            };
            btn.addEventListener('focus', selectCategory);
            btn.addEventListener('click', selectCategory); // Click also selects
        });

        // Events: Main Content Delegation
        overlay.querySelector('#filter-main').addEventListener('click', (e) => {
            const btn = e.target.closest('.modal-option-btn');
            if (btn) handleItemToggle(btn);
        });

        // Actions
        this.$('#btn-filter-clear').addEventListener('click', () => {
            this.state.filters = {};

            // Clear in-memory route filter and page parameters
            delete this.params.filters;
            delete this.params.page;

            // Invalidate cached memory pages for this library so stale pages are purged
            state.clearByPrefix(`library:state:${this.state.libraryId}`);

            // ------------------------------------------------------------------
            // Remove the persisted filter configuration since user cleared all.
            // ------------------------------------------------------------------
            if (!this._isSubView()) {
                const filtersKey = `pref:library:filters:${this.state.libraryId}`;
                storage.removeItem(filtersKey);
            }

            renderItems(this.state.activeFilterSection);
        });

        this.$('#btn-filter-apply').addEventListener('click', async () => {
            this.state.startIndex = 0;

            // Reset page parameter on applying new filter set
            delete this.params.page;

            // Synchronize active filters to route parameters
            if (this.state.filters && Object.keys(this.state.filters).length > 0) {
                this.params.filters = JSON.stringify(this.state.filters);
            } else {
                delete this.params.filters;
            }

            // Invalidate cached memory pages for this library so stale snapshots are purged
            state.clearByPrefix(`library:state:${this.state.libraryId}`);

            // ------------------------------------------------------------------
            // Persist the newly selected filters.
            // We stringify the filters object and store it locally so the active
            // filters are remembered across reloads and pages.
            // ------------------------------------------------------------------
            if (!this._isSubView()) {
                const filtersKey = `pref:library:filters:${this.state.libraryId}`;
                storage.setItem(filtersKey, JSON.stringify(this.state.filters));
            }

            await this._loadItems();
            this._closeFilterModal();

            // Restore Focus safely
            const btn = this.$('#btn-filter');
            if (btn) focusManager.focusElement(btn);
        });

        this.$('#btn-filter-close').addEventListener('click', () => {
            this._closeFilterModal();
            const btn = this.$('#btn-filter');
            if (btn) focusManager.focusElement(btn);
        });

        // Focus Management Registration
        this.registerFocusSection('filter-sidebar', overlay.querySelector('.filter-sidebar'), {
            orientation: 'vertical',
            leaveUp: 'filter-actions',
            leaveRight: 'filter-items',
            leaveLeft: 'filter-actions',
            leaveDown: 'filter-actions',
            selector: '.filter-category-btn',
            scroll: true // Enable automatic scrolling for TV navigation
        });

        this.registerFocusSection('filter-actions', overlay.querySelector('.modal-actions-library'), {
            orientation: 'horizontal',
            onMove: (direction) => {
                if (direction === 'up') {
                    // Return to the previous section using MEMORY (not spatial)
                    const prev = focusManager.getPreviousSection();
                    if (prev && ['filter-sidebar', 'filter-items'].includes(prev)) {
                        focusManager.setActiveSection(prev, true); // No fromElement = use memory
                        return true;
                    }
                } else if (direction === 'down') {
                    // Wrap to the top category in the sidebar
                    focusManager.setActiveSection('filter-sidebar', true, null, { enterTo: 'first' });
                    return true;
                }
                return false;
            },
            leaveLeft: 'filter-sidebar', // Return to sidebar
            selector: '.modal-action-btn'
        });

        // Initial Focus
        focusManager.setActiveSection('filter-sidebar');
        const firstCat = overlay.querySelector('.filter-category-btn');
        if (firstCat) firstCat.focus();
    },

    _refreshFilterChecks(overlay) {
        // No longer used, we re-render or handle manually
    },

    _closeFilterModal() {
        const overlay = this.$('#modal-overlay');
        if (!overlay) return;

        focusManager.unregister('filter-sidebar');
        focusManager.unregister('filter-items');
        focusManager.unregister('filter-actions');
        focusManager.unregister('filter-modal'); // Cleanup old name just in case

        this._dismissLibraryOverlay(overlay);
    }
};
