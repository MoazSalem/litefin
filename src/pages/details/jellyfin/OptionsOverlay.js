import { focusManager } from '../../../ui/FocusManager.js';

/** Build the shared dialog DOM. Each caller owns focus trapping and return behavior. */
export function createOptionsOverlay({ id, title, options, cancelId, cancelLabel }) {
    const existing = document.getElementById(id);
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.id = id;
    overlay.className = 'modal-overlay visible';
    document.body.appendChild(overlay);
    const optionsHtml = options
        .map(
            (opt) => `
            <button class="modal-option-btn" data-id="${opt.id}" tabindex="0">
                <span>${opt.label}</span>
            </button>
        `
        )
        .join('');

    overlay.innerHTML = `
        <div class="settings-modal" role="dialog" aria-modal="true">
            <div class="modal-header">
                <h2>${title}</h2>
            </div>
            <div class="modal-options">
                ${optionsHtml}
            </div>
            <div class="modal-actions">
                <button class="modal-action-btn" id="${cancelId}" tabindex="0">${cancelLabel}</button>
            </div>
        </div>
    `;

    return overlay;
}

/** Some menus wrap from the footer to the first option. Others stop at Cancel. */
export function registerOptionsFocus(overlay, optionsSection, actionsSection, options, wrap = false) {
    const list = { orientation: 'vertical', leaveDown: actionsSection, ...options };
    const footer = { orientation: 'horizontal', leaveUp: optionsSection };
    if (wrap) {
        list.leaveUp = actionsSection;
        footer.onMove = (direction) => {
            if (direction !== 'down') return false;
            focusManager.setActiveSection(optionsSection, true, null, { enterTo: 'first' });
            return true;
        };
    }
    focusManager.register(optionsSection, overlay.querySelector('.modal-options'), list);
    focusManager.register(actionsSection, overlay.querySelector('.modal-actions'), footer);
    focusManager.setActiveSection(optionsSection);
}
