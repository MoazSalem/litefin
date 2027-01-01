import { focusManager } from '../../../ui/FocusManager.js';
import { layoutManager } from '../../../ui/LayoutManager.js';
import { scrollController } from '../../../ui/ScrollController.js';
import { storage } from '../../../utils/StorageService.js';

export const AlphaPicker = {
    _renderAlphaPicker() {
        // Always show Alpha Picker as requested
        const showPicker = true;
        const container = this.$('#alpha-picker-container');
        const isRightPos = layoutManager.getAlphaPickerPosition() === 'right';

        if (container) {
            container.style.visibility = 'visible';

            // Docking hierarchy management:
            // When right-docked, reparent container directly to this.el (.library-page)
            // outside .library-scroll-container (.page-content). This completely detaches
            // it from the scroll container and any contain/transform stacking contexts,
            // locking the vertical rail fixed to the screen while the library scrolls underneath.
            // When top-positioned, return it to .library-header so it flows in normal document order.
            if (isRightPos) {
                if (this.el && container.parentElement !== this.el) {
                    this.el.appendChild(container);
                }
            } else {
                const header = this.$('#library-header');
                if (header && container.parentElement !== header) {
                    header.appendChild(container);
                }
            }
        }

        if (!showPicker) return;

        const picker = this.$('#alpha-picker');
        if (!picker) return;

        /* -----------------------------------------------------------------
         * Active Alphabet Highlight:
         * Uses scrollAlphaChar in unlimited scroll mode, or nameStartsWith in
         * standard filtering mode, providing immediate visual feedback.
         * ----------------------------------------------------------------- */
        const isScrollModeActive = this.state.isInfinite && storage.getItem('pref:alphaPickerScrollMode') !== 'false';
        const activeChar = isScrollModeActive
            ? this.state.scrollAlphaChar || this.state.nameStartsWith
            : this.state.nameStartsWith;

        picker.innerHTML = this.state.alphaPickerChars
            .map((char) => {
                const isActive = char === activeChar; // Simplified # logic
                return `
                <button class="alpha-btn ${isActive ? 'active' : ''}" 
                        data-char="${char}" 
                        tabindex="0">${char}</button>
            `;
            })
            .join('');

        // Configure focus registration depending on user-configured position
        if (isRightPos) {
            // Vertical orientation on the right edge: Up/Down traverses letters, Left jumps back to grid
            focusManager.register('alpha-picker', this.$('#alpha-picker'), {
                orientation: 'vertical',
                leaveUp: 'library-controls',
                leaveDown: null,
                leaveLeft: 'library-grid',
                leaveRight: null,
                enterTo: 'active-element'
            });
        } else {
            // Traditional horizontal orientation in the header: Left/Right traverses letters, Down jumps to grid
            focusManager.register('alpha-picker', this.$('#alpha-picker'), {
                orientation: 'horizontal',
                leaveUp: 'library-controls',
                leaveDown: 'library-grid',
                leaveLeft: 'sidebar',
                leaveRight: null,
                enterTo: 'active-element' // Focus the selected char
            });
        }
    },

    async _handleAlphaClick(e) {
        const btn = e.target.closest('.alpha-btn');
        if (!btn) return;

        const char = btn.dataset.char;

        /* -----------------------------------------------------------------
         * UNLIMITED SCROLL MODE QUICK-JUMP
         * In unlimited mode, instead of wiping out the library to request only
         * items starting with the selected letter, we scroll smoothly to that
         * letter's section in the full library.
         * ----------------------------------------------------------------- */
        const isScrollMode = this.state.isInfinite && storage.getItem('pref:alphaPickerScrollMode') !== 'false';
        if (isScrollMode) {
            await this._scrollToLetter(char);
            return;
        }

        if (this.state.nameStartsWith === char) {
            // Toggle off
            this.state.nameStartsWith = null;
        } else {
            this.state.nameStartsWith = char; // Store literal char ('#', 'A', etc.)
        }

        this.state.startIndex = 0;

        // Keep URL parameters in sync so pagination and state preserve the selected letter
        if (this.params.page) {
            delete this.params.page;
        }
        if (this.state.nameStartsWith) {
            this.params.char = this.state.nameStartsWith;
        } else {
            delete this.params.char;
        }

        // Update UI
        this._renderAlphaPicker();

        // Restore focus to the selected char
        const newBtn = this.$(`.alpha-btn[data-char="${char}"]`);
        if (newBtn) {
            focusManager.focusElement(newBtn);
        }

        await this._loadItems();

        // Scroll to top of content
        const scrollContainer = this.$('#library-scroll-container');
        if (scrollContainer) scrollContainer.scrollTop = 0;

        // Automatically transfer focus to the first card matching this letter
        const firstCard = this.$('#library-grid .media-card');
        if (firstCard) {
            focusManager.focusElement(firstCard);
        }
    },

    /**
     * =========================================================================
     * UPDATE ALPHA PICKER ACTIVE LETTER ON SCROLL
     * =========================================================================
     * Dynamically synchronizes the active highlighted letter button on the
     * alphabet selector rail as the user scrolls through the full library in
     * unlimited mode for real-time positional scrubbing.
     *
     * @param {number} currentRow - 0-based row index currently at viewport top
     * @param {Array} items - Full items array
     * @param {number} columns - Grid column count
     * =========================================================================
     */
    _updateAlphaPickerActiveLetter(currentRow, items, columns, targetItemIndex = null) {
        // Only active in unlimited mode with alpha scroll mode enabled
        const isScrollMode = this.state.isInfinite && storage.getItem('pref:alphaPickerScrollMode') !== 'false';
        if (!isScrollMode || !items || !items.length) return;

        // If a programmatic smooth scroll jump is currently in flight, keep the targeted letter locked
        if (scrollController.isVerticalAnimating && this._targetScrollLetter) {
            return;
        }
        this._targetScrollLetter = null;

        // Resolve item: prefer explicit item index if provided (e.g. active D-pad focus cursor)
        let item = null;
        if (targetItemIndex !== null && targetItemIndex >= 0 && targetItemIndex < items.length) {
            item = items[targetItemIndex];
        } else {
            // Check if user is navigating with D-pad and currently has a card focused
            const focused = focusManager.getFocused() || this._gridFocusElement;
            const grid = this.$('#library-grid');
            if (
                !this._isManualScroll &&
                focused &&
                grid &&
                grid.contains(focused) &&
                focused.classList.contains('media-card')
            ) {
                // Determine item from focused card
                if (
                    this._lastFocusItemIndex !== null &&
                    this._lastFocusItemIndex >= 0 &&
                    this._lastFocusItemIndex < items.length
                ) {
                    item = items[this._lastFocusItemIndex];
                } else {
                    const itemId = focused.dataset?.itemId;
                    if (itemId) {
                        item = items.find((it) => it.Id === itemId);
                    }
                }
            }

            // Fallback for manual scrolling (mouse wheel, magic remote, touch fling, or focus outside grid):
            // resolve first item on or near current visible row
            if (!item) {
                const itemIndex = Math.min(items.length - 1, Math.max(0, currentRow * columns));
                item = items[itemIndex];
            }
        }
        if (!item) return;

        // Extract normalized letter
        let char = this._getItemSortChar(item);
        if (!char || char < 'A' || char > 'Z') {
            char = '#';
        }

        // Only update DOM when the active letter actually changes
        if (this.state.scrollAlphaChar !== char) {
            this.state.scrollAlphaChar = char;
            const picker = this.$('#alpha-picker');
            if (picker) {
                // The letter follows the scroll without fading: the rail's colour fades run
                // on the main thread, and while scrolling Films the letter changes every
                // other row, so they repainted the page nearly every frame of the glide.
                // Removed two frames later, so focusing the rail keeps its animations.
                picker.classList.add('alpha-picker--instant');
                if (this._alphaInstantFrame) cancelAnimationFrame(this._alphaInstantFrame);
                this._alphaInstantFrame = requestAnimationFrame(() => {
                    this._alphaInstantFrame = requestAnimationFrame(() => {
                        this._alphaInstantFrame = null;
                        picker.classList.remove('alpha-picker--instant');
                    });
                });
                const allBtns = picker.querySelectorAll('.alpha-btn');
                allBtns.forEach((b) => b.classList.toggle('active', b.dataset.char === char));
            }
        }
    }
};
