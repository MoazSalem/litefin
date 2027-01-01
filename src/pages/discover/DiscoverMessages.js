import { router } from '../../core/Router.js';
import { i18n } from '../../utils/i18n.js';

export const DiscoverMessages = {
    _showMessage(text, withSettingsButton) {
        const el = this.$('#discover-message');
        if (!el) return;
        el.innerHTML = `
            <p>${text}</p>
            ${
                withSettingsButton
                    ? `<div class="discover-message-actions">
                           <button class="btn btn-secondary focusable" id="btn-discover-settings" tabindex="0">
                               ${i18n.t('SeerrOpenSettings')}
                           </button>
                       </div>`
                    : ''
            }
        `;
        el.classList.remove('hidden');

        const btn = this.$('#btn-discover-settings');
        if (btn) {
            btn.addEventListener('click', () => router.navigate('/settings'));
            this.registerFocusSection('discover-message', el, {
                orientation: 'horizontal',
                leaveLeft: 'sidebar'
            });
            this.setActiveSection('discover-message');
        }
    },

    _hideMessage() {
        this.$('#discover-message')?.classList.add('hidden');
    }
};
