import { api } from '../../../../api/index.js';
import { logger } from '../../../../utils/Logger.js';

const log = logger.create('DetailsPage');

export const AdditionalParts = {
    async _loadSpecialFeatures() {
        try {
            const features = await api.getSpecialFeatures(this._itemId);
            this._specialFeatures = features || [];

            if (this._specialFeatures.length > 0) {
                this._renderSpecialFeatures();
            }
        } catch (error) {
            log.warn('Failed to load special features', error);
            const section = this.$('#special-features-section');
            if (section) section.classList.add('hidden');
        }
    },

    _renderSpecialFeatures() {
        if (!this._specialFeatures || this._specialFeatures.length === 0) return;

        this._renderVirtualRow({
            sectionId: 'special-features-section',
            listId: 'special-features-row',
            items: this._specialFeatures,
            isLandscape: true,
            renderCard: (item) => this._renderMediaCard(item, true, 'thumb'),
            focusSectionName: 'details-special-features'
        });
    },

    /**
     * Fetch additional video parts for multi-part items (e.g. Part 2, Part 3 of a multi-disc movie).
     * Populates the Additional Parts section so users can view or start playback from any part.
     */
    async _loadAdditionalParts() {
        if (!['Movie', 'Video'].includes(this._item?.Type) && !(this._item?.PartCount > 1)) {
            return;
        }

        try {
            log.info('Fetching additional parts for item ID:', this._itemId);

            // Primary item ID to query additional parts for
            const targetId = this._item.PrimaryItemId || this._itemId;
            const item = this._item;
            const scope = api.itemMetadataScope;
            const requestedAt = Date.now();
            const response = await api.getAdditionalParts(targetId);
            const additionalParts = response?.Items || [];

            if (this._item !== item || scope !== api.itemMetadataScope) return;
            this._additionalParts = {
                rootId: targetId,
                primary: item.Id === targetId ? item : null,
                items: additionalParts,
                scope,
                requestedAt
            };

            if (additionalParts.length > 0) {
                log.info(`Loaded ${additionalParts.length} additional video part(s) for item ${targetId}`);

                // If current item is the primary item (Part 1), compile full list [this._item, ...additionalParts]
                const allParts = [this._item, ...additionalParts];

                // Ensure each part has clean display indexing if missing from server payload
                allParts.forEach((part, index) => {
                    // Match the episode rows: server progress can lag immediately after playback stops.
                    this._reconcileItemWithLastStopped(part);
                    if (!part.PartIndex) {
                        part.PartIndex = index + 1;
                    }
                });

                this._renderAdditionalParts(allParts);
            }
        } catch (error) {
            log.warn('Failed to load additional parts for item:', error);
        }
    },

    /**
     * Render the Additional Parts row using Virtual Card Row.
     * Allows selecting and initiating playback directly from any specific part.
     * @param {Object[]} parts - Array of video part items
     */
    _renderAdditionalParts(parts) {
        const section = this.$('#additional-parts-section');
        const container = this.$('#additional-parts-row');

        if (!section || !container || !parts || parts.length === 0) return;

        // Reveal the section on the Details Page
        section.classList.remove('hidden');

        // Render virtual horizontal card row for additional parts
        this._renderVirtualRow({
            sectionId: 'additional-parts-section',
            listId: 'additional-parts-row',
            items: parts,
            isLandscape: true,
            cardType: 'thumb',
            renderCard: (partItem) => {
                // Ensure card displays Part suffix if available
                const partLabel = partItem.PartIndex ? ` (Part ${partItem.PartIndex})` : '';
                const displayItem = {
                    ...partItem,
                    Name: partItem.Name?.includes('Part') ? partItem.Name : `${this._item.Name}${partLabel}`
                };
                return this._renderMediaCard(displayItem, true, 'thumb');
            },
            focusSectionName: 'details-additional-parts',
            onClick: (card) => {
                const targetItemId = card.dataset.itemId || card.dataset.id;
                if (targetItemId) {
                    log.info('Additional part card selected, launching playback from part ID:', targetItemId);
                    const partToPlay = parts.find((p) => String(p.Id) === String(targetItemId));
                    if (!partToPlay) return;
                    this._reconcileItemWithLastStopped(partToPlay);
                    const ticks = Number(partToPlay.UserData?.PlaybackPositionTicks);
                    this._play({ targetItem: partToPlay, resume: Number.isFinite(ticks) && ticks > 0 });
                }
            }
        });
    }
};
