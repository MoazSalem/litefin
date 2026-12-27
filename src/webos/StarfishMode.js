// SPDX-License-Identifier: MPL-2.0
// Map legacy companion modes to the equivalent integrated mode in this app.
export function normalizeStarfishMode(mode) {
    if (mode === 'auto' || mode === 'integrated-auto') return 'integrated-auto';
    if (mode === 'starfish' || mode === 'integrated') return 'integrated';
    return 'native';
}
export function isStarfishEnabled(mode) {
    return normalizeStarfishMode(mode) !== 'native';
}
