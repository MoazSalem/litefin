/** Eagerly mount enough cards to enter a Jellyfin row without building its full window. */
export function mediaRowSizing(isLandscape, itemCount) {
    return {
        visibleCount: isLandscape ? 8 : 12,
        initialWindow: isLandscape ? 5 : Math.min(7, itemCount)
    };
}
