import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';

export const FilterItems = {
    _createFilterItemRenderer(overlay, validSections) {
        // Local observer for lazy loading filter items
        let filterObserver = null;
        const BATCH_SIZE = 50;

        // Logic to Render Items for Active Section
        const renderItems = (sectionId, options = {}) => {
            const section = validSections.find((s) => s.id === sectionId);
            const container = overlay.querySelector('#filter-main');
            if (!section || !container) return;

            // Highlight active category in sidebar
            overlay.querySelectorAll('.filter-category-btn').forEach((btn) => {
                if (btn.dataset.id === sectionId) btn.classList.add('active');
                else btn.classList.remove('active');
            });

            this.state.activeFilterSection = sectionId;

            // --- Lazy Loading Setup ---
            // Disconnect previous observer
            if (filterObserver) {
                filterObserver.disconnect();
                filterObserver = null;
            }

            // Determine initial batch size
            // If we need to restore focus to a deep item, load enough to reach it
            let initialCount = BATCH_SIZE;
            if (options.restoreFocus) {
                const { key, value } = options.restoreFocus;
                // Find index of target item
                const targetIndex = section.items.findIndex((item) => {
                    const itemKey = item.key || section.itemKey;
                    const itemValue = item.value || '';
                    return itemKey === key && itemValue === value;
                });

                if (targetIndex !== -1) {
                    // Load up to target + buffer
                    initialCount = Math.max(BATCH_SIZE, targetIndex + 20);
                }
            }

            const totalItems = section.items.length;
            let loadedCount = 0;

            // Helper to render a chunk of items
            const appendItems = (startIndex, count) => {
                const chunk = section.items.slice(startIndex, startIndex + count);
                const html = chunk
                    .map((item) => {
                        // Determine checked state
                        let checked = false;
                        if (item.type === 'boolean') {
                            checked = !!this.state.filters[item.key];
                            if (item.key === 'IsSD') checked = this.state.filters['IsHD'] === false;
                        } else {
                            const stored = this.state.filters[section.itemKey];
                            if (stored) {
                                // Match against both pipe and legacy comma delimiters for backwards compatibility
                                const arr = stored.split(/[|,]/).map((s) => s.trim());
                                checked = arr.includes(item.value);
                            }
                        }

                        return `
                        <button class="modal-option-btn check-btn ${checked ? 'selected' : ''}"
                                data-type="${item.type}"
                                data-key="${item.key || section.itemKey}"
                                data-value="${item.value || ''}"
                                tabindex="0">
                            <div class="checkbox-box">
                                <span class="check-mark">✔</span>
                            </div>
                                <span class="btn-label" data-i18n="${item.label}">${i18n.t(item.label)}</span>
                        </button>
                    `;
                    })
                    .join('');

                // If starting from 0, replace content, otherwise append
                if (startIndex === 0) {
                    container.innerHTML = html;
                } else {
                    // Remove old sentinel if exists
                    const oldSentinel = container.querySelector('.filter-sentinel');
                    if (oldSentinel) oldSentinel.remove();

                    container.insertAdjacentHTML('beforeend', html);
                }

                loadedCount += chunk.length;

                // Add Sentinel if more items exist
                if (loadedCount < totalItems) {
                    const sentinelHtml = `<div class="filter-sentinel" style="height: 20px; width: 100%;"></div>`;
                    container.insertAdjacentHTML('beforeend', sentinelHtml);

                    const sentinel = container.querySelector('.filter-sentinel');
                    if (sentinel && filterObserver) {
                        filterObserver.observe(sentinel);
                    }
                }

                // Update FocusManager registry and cache
                // Note: Invalidate cache is crucial as DOM size changes
                this.registerFocusSection('filter-items', container, {
                    orientation: 'grid',
                    leaveLeft: 'filter-sidebar',
                    leaveRight: 'filter-actions', // Note: Spatial logic will handle this mostly
                    leaveDown: 'filter-actions',
                    selector: '.modal-option-btn'
                });
                focusManager.invalidateCache('filter-items');
            };

            // Start Observer
            if ('IntersectionObserver' in window) {
                filterObserver = new IntersectionObserver(
                    (entries) => {
                        entries.forEach((entry) => {
                            if (entry.isIntersecting) {
                                // Load next batch
                                appendItems(loadedCount, BATCH_SIZE);
                            }
                        });
                    },
                    { root: container, rootMargin: '200px' }
                );
            }

            // Render Initial Batch
            appendItems(0, initialCount);

            // Register filter-items section (Dynamic)
            this.registerFocusSection('filter-items', container, {
                orientation: 'grid', // Switch to grid for side-by-side items
                leaveLeft: 'filter-sidebar',
                leaveRight: 'filter-actions', // Restore Right -> Apply jump
                leaveDown: 'filter-actions',
                selector: '.modal-option-btn'
            });

            // --- Focus Restoration ---
            if (options.restoreFocus) {
                const { key, value } = options.restoreFocus;

                // Allow DOM to settle
                setTimeout(() => {
                    const selector = `.modal-option-btn[data-key="${key}"][data-value="${value || ''}"]`;
                    const nextBtn = container.querySelector(selector);
                    if (nextBtn) {
                        focusManager.focusElement(nextBtn, { scroll: true }); // Ensure we scroll to it
                    }
                }, 0);
            }
        };
        return renderItems;
    }
};
