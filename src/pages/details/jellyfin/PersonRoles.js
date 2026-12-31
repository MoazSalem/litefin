import { api } from '../../../api/index.js';
import { i18n } from '../../../utils/i18n.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('PersonPage');

export const PersonRoles = {
    /**
     * Load character roles in background and update cards when ready
     */
    async _loadRolesInBackground() {
        if (this._isDestroyed) return;
        try {
            // The Litefin plugin already includes people in the first response.
            let items = this._items;
            if (!items?.some((item) => item.People?.length)) {
                const result = await api.getPersonItemsWithRoles(this._personId);
                if (this._isDestroyed) return;
                items = result.Items || [];
            }

            this._roleMap = new Map();
            items.forEach((item) => {
                const person = item.People?.find((p) => p.Id === this._personId);
                if (person?.Role) this._roleMap.set(item.Id, person.Role);
            });
            this._applyRolesToCards();
            log.debug(`Applied ${this._roleMap.size} character roles`);
        } catch (error) {
            log.warn('Could not load character roles', error);
        }
    },

    /**
     * Apply stored roles to visible cards (called after initial load and after expansion)
     */
    _applyRolesToCards() {
        if (!this._roleMap || this._roleMap.size === 0) return;

        this._roleMap.forEach((role, itemId) => {
            const card = this.$(`.media-card[data-item-id="${itemId}"]`);
            if (card) {
                const subtitle = card.querySelector('.card-subtitle');
                if (subtitle) {
                    const currentText = subtitle.textContent;
                    // Add role to existing subtitle (e.g., "2024 · as John Smith")
                    const asPrefix = i18n.t('LabelAsRole', ['']).trim();
                    if (!currentText.includes(asPrefix)) {
                        subtitle.textContent = currentText
                            ? `${currentText} · ${i18n.t('LabelAsRole', [role])}`
                            : i18n.t('LabelAsRole', [role]);
                    }
                } else {
                    // Create subtitle if it doesn't exist
                    const cardInfo = card.querySelector('.card-info');
                    if (cardInfo) {
                        const newSubtitle = document.createElement('div');
                        newSubtitle.className = 'card-subtitle';
                        newSubtitle.textContent = i18n.t('LabelAsRole', [role]);
                        cardInfo.appendChild(newSubtitle);
                    }
                }
            }
        });
    }
};
