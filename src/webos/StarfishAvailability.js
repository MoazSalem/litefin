// SPDX-License-Identifier: MPL-2.0
// Only the explicit native-service package receives this marker at staging time.
export function hasIntegratedStarfish() {
    return typeof document !== 'undefined' &&
        document.querySelector?.('meta[name="litefin-starfish"]')?.getAttribute('content') === 'enabled';
}
