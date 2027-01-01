/** Each page owns one observer. Ignore notifications queued before replacement or teardown. */
export function observeRowSentinel(page, selector, distance, loadMore) {
    stopRowSentinel(page);
    const sentinel = page.$(selector);
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
        (entries) => {
            if (page._sentinelObserver === observer && entries[0]?.isIntersecting) loadMore();
        },
        { rootMargin: `${distance}px 0px`, threshold: 0.01 }
    );
    page._sentinelObserver = observer;
    observer.observe(sentinel);
}

export function stopRowSentinel(page) {
    page._sentinelObserver?.disconnect();
    page._sentinelObserver = null;
}
