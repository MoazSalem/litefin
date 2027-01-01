/**
 * Install stateless sections once per page class. Preserve class method descriptors
 * and the original Page receiver for focus, modal callbacks and lifecycle cleanup.
 * No per-instance copies or bound closures on the TV render path.
 */
export function composePage(PageClass, ...sections) {
    for (const section of sections) {
        for (const key of Object.keys(section)) {
            if (Object.prototype.hasOwnProperty.call(PageClass.prototype, key)) {
                throw new Error(`Duplicate page method: ${key}`);
            }
            Object.defineProperty(PageClass.prototype, key, {
                value: section[key],
                configurable: true,
                writable: true
            });
        }
    }
}
