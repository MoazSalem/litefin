/**
 * Restore missing images in the visible portion of a webOS library grid.
 * Geometry is independent of the remote's focus, including pagination controls.
 * Never changes scroll, focus, data-src, or existing loaded/in-flight images.
 */
export function loadVisibleLibraryPosters(grid, viewport, loader, width, height) {
    const rect = viewport.getBoundingClientRect();
    const top = Math.max(0, rect.top);
    const bottom = Math.min(height, rect.bottom);
    const left = Math.max(0, rect.left);
    const right = Math.min(width, rect.right);
    if (!(bottom > top && right > left)) return 0;

    let count = 0;
    const rows = grid.querySelectorAll('.virtual-grid-row:not([data-skeleton="true"])');
    // Geometry is read before issuing any image loads to avoid layout thrash.
    const visible = Array.from(rows).filter((row) => {
        const r = row.getBoundingClientRect();
        return r.bottom > r.top && r.right > r.left &&
            r.bottom > top && r.top < bottom && r.right > left && r.left < right;
    });
    for (const row of visible) {
        const images = row.querySelectorAll('img[data-src]:not(.loaded):not([data-lazy-loading])');
        for (const img of images) {
            if (!img.dataset.src || img.isConnected === false) continue;
            loader.forceLoad(img, true);
            count++;
        }
    }
    return count;
}
