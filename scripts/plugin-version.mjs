/**
 * ============================================================================
 * Litefin Client Plugin - Version Resolution
 * ============================================================================
 * Works out the version a Litefin Client Plugin build is published with.
 *
 * Jellyfin compares plugin versions as four-part .NET versions, and two rules
 * follow from that:
 *
 * 1. The version in meta.json / the repository manifest must be the same four
 *    parts as the plugin assembly's version. Jellyfin lists installed plugins
 *    with the assembly version (2.10.20.0), but finds them by the meta.json
 *    version: with "2.10.20" there, the dashboard's Uninstall asks for
 *    2.10.20.0, finds nothing, and fails.
 * 2. Every beta (dev) build needs a higher version than the one before it.
 *    Jellyfin only updates a plugin when the catalog has a higher version, so
 *    beta builds that all said 2.10.20 were never installed after the first.
 *    Dev builds get their build number as the fourth part (dev-b165-... ->
 *    2.10.20.165).
 * ============================================================================
 */

const MAX_PART = 65534; // .NET AssemblyVersion parts are 16-bit

/**
 * Parses a single non-negative integer version segment within .NET's 16-bit limit.
 * Rejects trailing non-digits (unlike parseInt) so malformed versions fail fast.
 *
 * @param {string|number} raw - Raw segment value
 * @returns {number|null} Parsed integer in [0, MAX_PART], or null if invalid
 */
function parseVersionPart(raw) {
    const str = String(raw).trim();
    if (!/^\d+$/.test(str)) {
        return null;
    }

    const num = Number(str);
    return Number.isInteger(num) && num >= 0 && num <= MAX_PART ? num : null;
}

/**
 * Resolves the four-part version for a plugin build.
 *
 * @param {string} version - App version from config.xml, e.g. "2.10.20"
 * @param {Object} [options]
 * @param {boolean} [options.isBeta=false] - Beta (dev) build
 * @param {string} [options.tagName] - Release tag the build is published under, e.g. "dev-b165-ae74c4a"
 * @param {string|number} [options.buildNumber] - Explicit build number for beta builds (wins over the tag)
 * @returns {string} Four-part version, e.g. "2.10.20.0" or "2.10.20.165"
 */
export function resolvePluginVersion(version, options = {}) {
    const { isBeta = false, tagName = '', buildNumber } = options;
    const rawParts = String(version || '')
        .trim()
        .replace(/^v/i, '')
        .split('.');
    const parts = rawParts.map(parseVersionPart);

    if (parts.length < 2 || parts.length > 4 || parts.some((p) => p === null)) {
        throw new Error(`Invalid plugin version "${version}"`);
    }
    while (parts.length < 4) parts.push(0);

    if (isBeta) {
        const fromTag = /^dev-b(\d+)(?:-|$)/i.exec(String(tagName || ''));
        const hasExplicitBuild = buildNumber !== undefined && buildNumber !== null && buildNumber !== '';
        if (hasExplicitBuild || fromTag) {
            const build = parseVersionPart(hasExplicitBuild ? buildNumber : fromTag[1]);
            if (build === null) {
                throw new Error(`Invalid plugin build number "${buildNumber ?? tagName}"`);
            }
            parts[3] = build;
        }
    }

    return parts.join('.');
}
