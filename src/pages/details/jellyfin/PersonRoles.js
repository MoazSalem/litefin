import { api } from '../../../api/index.js';
import { i18n } from '../../../utils/i18n.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('PersonPage');

export const PersonRoles = {
    /**
     * Load character roles in background and update cards when ready
     */
    async _loadRolesInBackground() {
        try {
            // Check if items already have roles attached via Litefin plugin
            const hasPrePopulatedRoles = this._items?.some((item) => item.People && item.People.length > 0);

            if (hasPrePopulatedRoles) {
                this._roleMap = new Map();
                this._items.forEach((item) => {
                    if (item.People) {
                        const person = item.People.find((p) => p.Id === this._personId);
                        if (person?.Role) {
                            this._roleMap.set(item.Id, person.Role);
                        }
                    }
                });
                this._applyRolesToCards();
                log.debug(`Applied ${this._roleMap.size} character roles from plugin single-pass response`);
                return;
            }

            // Fallback: Fetch roles via secondary API request if plugin is not available
            const result = await api.getPersonItemsWithRoles(this._personId);
            const itemsWithPeople = result.Items || [];

            // Build role lookup map
            this._roleMap = new Map();
            itemsWithPeople.forEach((item) => {
                if (item.People) {
                    const person = item.People.find((p) => p.Id === this._personId);
                    if (person?.Role) {
                        this._roleMap.set(item.Id, person.Role);
                    }
                }
            });

            // Apply roles to visible cards
            this._applyRolesToCards();

            log.debug(`Added ${this._roleMap.size} character roles via fallback request`);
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
            const card = document.querySelector(`.media-card[data-item-id="${itemId}"]`);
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
