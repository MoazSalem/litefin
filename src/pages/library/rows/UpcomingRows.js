import { i18n } from '../../../utils/i18n.js';

export const UpcomingRows = {
    _groupUpcomingItems(result) {
        const items = result.Items || [];

        // Sort by date first to ensure correct grouping order
        items.sort((a, b) => new Date(a.PremiereDate || a.AirTime) - new Date(b.PremiereDate || b.AirTime));

        const rows = [];
        let currentBatch = null;
        let currentKey = '';

        items.forEach((item) => {
            const dateStr = item.PremiereDate || item.AirTime;
            if (!dateStr) return;

            const date = new Date(dateStr);
            const key = date.toDateString(); // Groups by day

            if (key !== currentKey) {
                if (currentBatch) rows.push(currentBatch);
                currentKey = key;
                currentBatch = {
                    date: date,
                    items: []
                };
            }
            currentBatch.items.push(item);
        });
        if (currentBatch) rows.push(currentBatch);

        // Format Rows
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const tomorrow = new Date(today);
        tomorrow.setDate(tomorrow.getDate() + 1);

        const displayRows = rows.map((group) => {
            const d = group.date;
            // Reset time for strictly date comparison
            const dZero = new Date(d);
            dZero.setHours(0, 0, 0, 0);

            let title = d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

            if (dZero.getTime() === today.getTime()) title = i18n.t('Today');
            else if (dZero.getTime() === tomorrow.getTime()) title = i18n.t('Tomorrow');

            return {
                title: title,
                items: group.items,
                genreId: null // Static header
            };
        });
        return displayRows;
    }
};
