import { i18n } from '../../../utils/i18n.js';

/** Providers supply their own place label and optional department. */
export function renderPersonHeader(page, { name, birth, death, place, department }) {
    const title = page.$('#person-name');
    if (title) title.textContent = name || '';

    const meta = page.$('#person-meta');
    if (!meta) return;
    const parts = [];
    const addYear = (date, key, fallback) => {
        if (!date) return;
        const year = new Date(date).getFullYear();
        if (!isNaN(year)) parts.push(i18n.t(key, [year]) || fallback + ' ' + year);
    };
    addYear(birth, 'BirthDateValue', 'Born');
    addYear(death, 'DeathDateValue', 'Died');
    if (place) parts.push(place);
    if (department) parts.push(department);
    meta.textContent = parts.join(' • ');
}
