/**
 * ============================================================================
 * Litefin Packaging - config.xml Service Stripping
 * ============================================================================
 *
 * Strips service-related entries from the config.xml copied into a build
 * directory. Used by gulp packaging tasks for builds that don't ship the
 * ytresolver background service (ultra-legacy Tizen WGT / WebOS IPK without
 * service) and, in eden-only mode, by the standard Ultra-Legacy package.
 * Kept in scripts/ (not gulpfile.mjs) so it is not exposed as a Gulp task.
 * ============================================================================
 */

import { existsSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';

/*
 * Strip service-related entries and optional settings from the config.xml that
 * was copied into a build directory.
 *
 * Removes:
 *   • <tizen:service> ... </tizen:service>  — the service registration block
 *   • <tizen:metadata key="...use.preview" value="bg_service"/>  — the Samsung
 *     preview metadata that flags this app as having a background service;
 *     meaningless (and potentially harmful) without the service itself.
 *   • <tizen:operation name="http://samsung.com/appcontrol/operation/eden_resume"/>
 *     (and any <tizen:app-control> block left without operations) — unsupported on
 *     certain legacy Tizen hardware and causes installation failures.
 *   • Optionally <tizen:setting ... /> — if stripSetting is true, removes setting tag
 *     which causes installation errors on certain legacy hardware.
 *   • Optionally appId — rewrites the <tizen:application id="..."> attribute (e.g.
 *     'LitefinApp.litefin' for Ultra-Legacy No-Service builds).
 *   • Optionally stripEdenOnly — removes ONLY the eden_resume operation (and the
 *     app-control block it empties), keeping the service, preview metadata and
 *     tizen:setting. Used by the standard Ultra-Legacy package: required_version
 *     "2.3" combined with the eden_resume operation is rejected with
 *     install failed[118] on Tizen 2.4 (issue #681), while either entry alone
 *     installs fine. Eden resume is a Tizen 3.0+ Smart Hub feature, so dropping
 *     it is a no-op on the 2.3/2.4 hardware this tier targets.
 *
 * We edit the COPY inside buildDir — the root config.xml is never touched,
 * so concurrent build tasks targeting other variants are unaffected.
 */
export function stripServiceFromConfig(buildDir, stripSetting = false, appId = null, stripEdenOnly = false) {
    const configPath = path.join(buildDir, 'config.xml');

    // Bail out gracefully if webpack hasn't copied the config yet
    if (!existsSync(configPath)) {
        console.warn(`stripServiceFromConfig: ${configPath} not found, skipping`);
        return;
    }

    // Read the webpack-copied config.xml from the build output dir
    let xml = readFileSync(configPath, 'utf8');

    // In eden-only mode the service (and its preview flags) ships as-is; only
    // the eden_resume operation below is removed.
    if (!stripEdenOnly) {
        // Remove the entire <tizen:service> ... </tizen:service> block.
        // Non-greedy + dotAll (\s\S) handles multi-line blocks cleanly.
        xml = xml.replace(/<tizen:service[\s\S]*?<\/tizen:service>\s*/g, '');

        // Remove the Samsung preview metadata self-closing tag — this flag tells
        // the launcher the app has a background service, which no longer applies.
        xml = xml.replace(/<tizen:metadata[^>]*key="[^"]*use\.preview"[^>]*\/>\s*/g, '');

        // Remove the Samsung preview privilege tag
        xml = xml.replace(/<tizen:privilege[^>]*name="http:\/\/developer\.samsung\.com\/privilege\/preview"[^>]*\/>\s*/g, '');
    }

    // Remove the Samsung eden_resume app-control operation, which causes installation
    // failures on older Tizen TVs that do not recognize this operation URI.
    // Matches both self-closing and paired operation tags.
    xml = xml.replace(
        /<tizen:operation\b[^>]*name="http:\/\/samsung\.com\/appcontrol\/operation\/eden_resume"[^>]*(?:\/>|>[\s\S]*?<\/tizen:operation>)\s*/g,
        ''
    );

    // If an <tizen:app-control> block now has no <tizen:operation> children left,
    // strip the whole block so config.xml remains valid against the Tizen schema.
    // The emptiness check is scoped to each block's own contents (a lookahead
    // over the rest of the document would wrongly keep an empty block whenever
    // any later block still has an operation).
    xml = xml.replace(/<tizen:app-control\b[^>]*>([\s\S]*?)<\/tizen:app-control>\s*/g, (match, inner) =>
        /<tizen:operation\b/.test(inner) ? match : ''
    );

    // Optionally remove the tizen:setting tag if requested for no-service legacy builds.
    // Handles both self-closing (<tizen:setting .../>) and explicit closing (<tizen:setting ...></tizen:setting>) tags.
    if (stripSetting) {
        xml = xml.replace(/<tizen:setting[\s\S]*?(?:\/>|<\/tizen:setting>)\s*/g, '');
    }

    // Optionally rewrite application id (e.g. 'LitefinApp.litefin' for Ultra-Legacy No-Service builds)
    if (appId) {
        xml = xml.replace(/(<tizen:application[^>]*\bid=")[^"]*(")/, `$1${appId}$2`);
    }

    writeFileSync(configPath, xml, 'utf8');
    console.info(
        stripEdenOnly
            ? `Stripped eden_resume app-control from ${configPath} (service kept)`
            : `Stripped <tizen:service>, use.preview metadata, preview privilege, and eden_resume${stripSetting ? ' (and tizen:setting)' : ''}${appId ? ` (application id set to '${appId}')` : ''} from ${configPath}`
    );
}
