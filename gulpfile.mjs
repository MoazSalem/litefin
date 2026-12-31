import gulp from 'gulp';
import { deleteAsync as del } from 'del';
import {
    readFileSync,
    writeFileSync,
    createWriteStream,
    copyFileSync,
    existsSync,
    renameSync,
    cpSync,
    mkdirSync
} from 'fs';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import archiver from 'archiver';
import path from 'path';
import { moveTauriOutputs, cleanObsoleteArtifacts } from './scripts/move-tauri-artifacts.js';

/*
 * exec() buffers ALL stdout + stderr in the parent process's RAM.
 * For non-webpack commands (ares-package, etc.) that's fine — output is small.
 * We still bump maxBuffer to 10 MB as a safety net.
 */
const _execAsync = promisify(exec);
const execAsync = (cmd, opts = {}) => _execAsync(cmd, { maxBuffer: 10 * 1024 * 1024, ...opts });

/*
 * For webpack builds we use spawn() with stdio: 'inherit'.
 * This streams output directly to the parent's terminal with ZERO buffering
 * in the parent process, which is critical on CI runners where the combined
 * parent + child memory can exceed the runner's ~7 GB limit.
 */
function spawnAsync(command, opts = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, {
            stdio: 'inherit',
            shell: true,
            ...opts
        });
        child.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`Command "${command}" exited with code ${code}`));
            } else {
                resolve();
            }
        });
        child.on('error', reject);
    });
}

console.info('Building Litefin');

// Read version from config.xml (Single Source of Truth)
// We already validated this regex in webpack.config.cjs
const configXmlContent = readFileSync('./config.xml', 'utf8');
const versionMatch = configXmlContent.match(/<widget[^>]*\sversion="([^"]+)"/);
const version = versionMatch ? versionMatch[1] : '0.0.0';

// Read appId from appinfo.json so we can predict the IPK filename that
// ares-package generates and rename it to match our naming convention.
const appinfoContent = JSON.parse(readFileSync('./appinfo.json', 'utf8'));
const appId = appinfoContent.id; // e.g. org.litefin.app

console.log(`Package Version: ${version}`);

// ============================================================================
// Clean tasks
// ============================================================================

function clean() {
    return del(['build/**', '!build']);
}

function cleanDist() {
    return del(['dist/**', '!dist']);
}

function cleanWgt() {
    return del(['*.wgt']);
}

function cleanIpk() {
    return del(['*.ipk']);
}

/*
 * Remove all desktop and mobile Tauri application packages from the repository root.
 * Targets Windows installers (.exe, .msi), Linux packages (.deb, .AppImage, .rpm),
 * macOS disk images (.dmg), and Android packages (.apk, .aab).
 */
function cleanTauri() {
    return del(['*.exe', '*.msi', '*.deb', '*.AppImage', '*.rpm', '*.dmg', '*.apk', '*.aab']);
}

// ============================================================================
// Build tasks (webpack) — all use spawnAsync to avoid buffering output in RAM
// ============================================================================

/** Base webpack command shared by every build */
const WP = 'npx webpack --config webpack.config.cjs';

async function webpackModern() {
    // Compiles the modern bundle targeting ES6+ environments directly
    console.info('Building Modern bundle (No Transpilation)...');
    await spawnAsync(`${WP} --config-name modern`);
    console.info('Modern build complete');
}

async function webpackNormal() {
    console.info('Building Normal bundle (Chromium 63, Partialy transpilied)...');
    await spawnAsync(`${WP} --config-name normal`);
    console.info('Normal build complete');
}

/** Build task for the normal oblong Tizen variant using icon_oblong.png */
async function webpackNormalOblong() {
    console.info('Building Normal Oblong bundle (Chromium 63, Partialy transpilied, oblong icon)...');
    // Run webpack config for normal-oblong
    await spawnAsync(`${WP} --config-name normal-oblong`);
    console.info('Normal Oblong build complete');
}

async function webpackDebug() {
    // Debug build: same as ES6 but with source maps — for on-device debugging via sdb
    console.info('Building Debug bundle (ES6 + source maps)...');
    await spawnAsync(`${WP} --config-name debug`);
    console.info('Debug build complete');
}

async function webpackLegacy() {
    console.info('Building legacy bundle (Fully Transpiled To ES5)...');
    // Raise the heap cap — legacy Babel + Terser is very RAM-hungry on CI
    await spawnAsync(`${WP} --config-name legacy`, {
        env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=4096' }
    });
    console.info('Legacy build complete');
}

async function webpackUltraLegacy() {
    console.info('Building ultra-legacy bundle (Tizen 2.3 / Chrome 38)...');
    // Ultra-legacy churns through the most Babel + polyfill code — needs ample heap room
    await spawnAsync(`${WP} --config-name ultra-legacy`, {
        env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=4096' }
    });
    console.info('Ultra-Legacy build complete');
}

async function webpackAll() {
    console.info('Building all bundles sequentially to prevent OOM...');
    await webpackModern();
    await webpackNormal();
    // Build the new normal-oblong package
    await webpackNormalOblong();
    await webpackLegacy();
    await webpackUltraLegacy();
    console.info('All builds complete');
}

// ============================================================================
// Copy signature files
// ============================================================================

function copySignatures(buildDir) {
    const signatureFiles = [
        { src: '.sign/author-signature.xml', dest: `${buildDir}/author-signature.xml` },
        { src: '.sign/signature1.xml', dest: `${buildDir}/signature1.xml` }
    ];

    let copied = false;
    for (const file of signatureFiles) {
        if (existsSync(file.src)) {
            copyFileSync(file.src, file.dest);
            copied = true;
        }
    }

    if (copied) {
        console.info(`Added signature files to ${buildDir}`);
    } else {
        console.warn('Warning: No signature files found in .sign/');
    }
}

// ============================================================================
// Package helpers
// ============================================================================

/*
 * Strip service-related entries and optional settings from the config.xml that
 * was copied into a build directory. Used for builds that don't ship the
 * ytresolver background service (ultra-legacy Tizen WGT / WebOS IPK without service).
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
 *
 * We edit the COPY inside buildDir — the root config.xml is never touched,
 * so concurrent build tasks targeting other variants are unaffected.
 */
function stripServiceFromConfig(buildDir, stripSetting = false, appId = null) {
    const configPath = path.join(buildDir, 'config.xml');

    // Bail out gracefully if webpack hasn't copied the config yet
    if (!existsSync(configPath)) {
        console.warn(`stripServiceFromConfig: ${configPath} not found, skipping`);
        return;
    }

    // Read the webpack-copied config.xml from the build output dir
    let xml = readFileSync(configPath, 'utf8');

    // Remove the entire <tizen:service> ... </tizen:service> block.
    // Non-greedy + dotAll (\s\S) handles multi-line blocks cleanly.
    xml = xml.replace(/<tizen:service[\s\S]*?<\/tizen:service>\s*/g, '');

    // Remove the Samsung preview metadata self-closing tag — this flag tells
    // the launcher the app has a background service, which no longer applies.
    xml = xml.replace(/<tizen:metadata[^>]*key="[^"]*use\.preview"[^>]*\/>\s*/g, '');

    // Remove the Samsung preview privilege tag
    xml = xml.replace(/<tizen:privilege[^>]*name="http:\/\/developer\.samsung\.com\/privilege\/preview"[^>]*\/>\s*/g, '');

    // Remove the Samsung eden_resume app-control operation, which causes installation
    // failures on older Tizen TVs that do not recognize this operation URI.
    xml = xml.replace(/<tizen:operation[^>]*name="http:\/\/samsung\.com\/appcontrol\/operation\/eden_resume"[^>]*\/>\s*/g, '');

    // If an <tizen:app-control> block now has no <tizen:operation> children left,
    // strip the whole block so config.xml remains valid against the Tizen schema.
    xml = xml.replace(/<tizen:app-control>(?![\s\S]*?<tizen:operation\b)[\s\S]*?<\/tizen:app-control>\s*/g, '');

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
    console.info(`Stripped <tizen:service>, use.preview metadata, preview privilege, and eden_resume${stripSetting ? ' (and tizen:setting)' : ''}${appId ? ` (application id set to '${appId}')` : ''} from ${configPath}`);
}

/*
 * Create a Tizen .wgt package (zip archive) from a build directory.
 *
 * @param {string}  buildDir        - Path to the compiled output directory.
 * @param {string}  outputName      - Destination .wgt filename.
 * @param {boolean} [includeServices=true] - When false, the `services/`
 *   directory is NOT bundled into the archive. Set this to false for build
 *   targets that do not support Tizen background services (ultra-legacy).
 */
async function createWgt(buildDir, outputName, includeServices = true) {
    return new Promise((resolve, reject) => {
        const output = createWriteStream(outputName);
        const archive = archiver('zip', { zlib: { level: 9 } });

        output.on('close', () => {
            console.info(`Package created: ${outputName} (${archive.pointer()} bytes)`);
            resolve();
        });

        archive.on('error', (err) => reject(err));

        archive.pipe(output);

        // Exclude WebOS-only launcher assets and app metadata from Tizen packages.
        // icon-130.png is now included in Tizen builds (referenced by config.xml),
        // so it is no longer in the ignore list.
        archive.glob('**/*', {
            cwd: buildDir,
            ignore: ['appinfo.json', 'js/webOSTV.js']
        });

        // Only include the background-service directory when the build target
        // actually supports it. Ultra-legacy (Tizen 2.x) omits it entirely.
        if (includeServices && existsSync('services')) {
            archive.directory('services/', 'services');
        }

        archive.finalize();
    });
}

/*
 * @param {boolean} [includeServices=true] - When false, the `services/` directory
 *   is NOT passed to ares-package. Set this to false for ultra-legacy WebOS builds
 *   where the ytresolver service is not supported.
 */
async function createIpk(buildDir, outputDir, finalName, includeServices = true) {
    /*
     * IMPORTANT: We must NOT modify `buildDir` directly because the Tizen WGT
     * packaging tasks may be reading from the same directory in parallel.
     * Instead, copy the build output to a uniquely-named staging directory,
     * strip the Tizen-only `config.xml` from the copy, then package from there.
     */
    const safeName = (finalName || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
    const stagingDir = `${buildDir}-webos-staging-${safeName}`;

    // Wipe any leftover staging dir from a previous failed run
    await del([stagingDir]);

    // Copy the entire build output to the staging directory using Node's
    // built-in cpSync — avoids xcopy/cp platform differences and path issues.
    console.info(`Staging WebOS build: ${buildDir} → ${stagingDir}`);
    cpSync(buildDir, stagingDir, { recursive: true });
    if (!includeServices || !existsSync('services')) markTrailerServiceUnavailable(stagingDir);

    /*
     * Remove Tizen-specific files that ares-package doesn't recognise and
     * that must NOT appear inside a WebOS IPK package.
     *
     * When `buildPackage` runs, all Tizen and WebOS packaging tasks execute in
     * parallel via gulp.parallel(). The Tizen tasks call copySignatures(buildDir)
     * which writes author-signature.xml / signature1.xml directly into the shared
     * buildDir (e.g. dist/modern/). If our cpSync above runs AFTER those files land,
     * they get dragged into the IPK — which is why `npm run package` produces a
     * larger IPK than `npm run package:webos-modern` (where no signatures are written).
     *
     * Deleting them here from the staging copy is the safest fix; it mirrors what
     * we already do for config.xml and does not touch the original buildDir.
     *
     * assets/warmup.mp4 is the Tizen boot-warmup clip: WebOS has no AVPlay plane
     * to warm, so it is dropped from the IPK staging copy (the original
     * dist/<tier>/assets/ file stays intact for the parallel Tizen WGT task).
     */
    const tizenOnlyFiles = [
        path.join(stagingDir, 'config.xml'),
        path.join(stagingDir, 'author-signature.xml'),
        path.join(stagingDir, 'signature1.xml'),
        path.join(stagingDir, 'tile_1920x1080.png'),
        path.join(stagingDir, 'assets/icon.png'),
        path.join(stagingDir, 'icon.png'),
        path.join(stagingDir, 'assets/warmup.mp4')
    ];
    await del(tizenOnlyFiles.filter((f) => existsSync(f)));

    /*
     * Copy WebOS-specific splash assets from the project root.
     * The icon-80.png and icon-130.png are already compiled into assets/ by webpack,
     * and appinfo.json has been updated to point to assets/icon-80.png and assets/icon-130.png.
     * Therefore, we only need to copy splash.png from the project root assets/ folder.
     */
    const webosAssets = [{ src: 'assets/splash.png', dest: path.join(stagingDir, 'assets', 'splash.png') }];

    for (const asset of webosAssets) {
        if (existsSync(asset.src)) {
            // Ensure asset sub-directory exists (e.g. assets/ for splash)
            mkdirSync(path.dirname(asset.dest), { recursive: true });
            copyFileSync(asset.src, asset.dest);
            console.info(`Copied WebOS asset: ${asset.src} → ${asset.dest}`);
        } else {
            console.warn(`WebOS asset not found (skipping): ${asset.src}`);
        }
    }

    console.info(`Running ares-package on ${stagingDir}...`);
    try {
        /*
         * --no-minify: ares-package ships with an old UglifyJS-based minifier
         * that can't handle ES6+ syntax (optional chaining, arrow functions, etc.).
         * All our webpack builds are already fully minified in production mode,
         * so disabling ares-package's minification step is correct and necessary.
         *
         * PARALLELISM: we output to a unique per-variant subdirectory, NOT to the
         * shared root '.'. All 4 WebOS tasks run in parallel and ares-package always
         * names its output `{appId}_{version}_all.ipk`. Without isolation, all 4
         * tasks race to create and rename that exact filename, and only 2 survive.
         */
        const ipkOutDir = `${stagingDir}-out`;
        mkdirSync(ipkOutDir, { recursive: true });

        // Only pass the services directory to ares-package when this build
        // variant actually ships the background service.
        let servicesArg = includeServices && existsSync('services') ? '"services"' : '';
        // Explicit Phase4 webOS build only; upstream/Tizen builds are unchanged.
        const phase4Service = process.env.LITEFIN_PHASE4_SERVICE;
        if (phase4Service) {
            if (!includeServices || !existsSync(path.join(phase4Service, 'starfish-probe'))) {
                throw new Error('Phase4 ARM native service missing');
            }
            const manifestPath = path.join(stagingDir, 'appinfo.json');
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
            if (manifest.id !== 'org.litefin.starfish') {
                throw new Error('Starfish experimental package must use the separate org.litefin.starfish identity');
            }
            const indexPath = path.join(stagingDir, 'index.html');
            const html = readFileSync(indexPath, 'utf8');
            if (!html.includes('</head>')) throw new Error('Missing HTML head');
            writeFileSync(indexPath, html.replace('</head>', '<meta name="litefin-starfish" content="enabled"></head>'));
            manifest.transparent = true;
            writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
            servicesArg += ` "${phase4Service}"`;
        }
        const { stdout, stderr } = await execAsync(
            `npx ares-package --no-minify "${stagingDir}" ${servicesArg} -o "${ipkOutDir}"`
        );
        if (stdout) console.info(stdout);
        if (stderr) console.warn(stderr);

        // Rename the generated IPK and move it to the final output directory
        const generatedName = path.join(ipkOutDir, `${appId}_${version}_all.ipk`);
        const targetName = path.join(outputDir, finalName || `${appId}_${version}_all.ipk`);
        if (existsSync(generatedName)) {
            renameSync(generatedName, targetName);
            console.info(`Renamed IPK → ${path.basename(targetName)}`);
        } else {
            console.warn(`Expected IPK not found: ${generatedName}`);
        }

        // Clean up the unique IPK output dir
        await del([ipkOutDir]);
    } catch (error) {
        console.error('Failed to create IPK:', error);
        throw error;
    } finally {
        // Always clean up staging dir, even on error
        await del([stagingDir]);
    }
}

// ============================================================================
// Package tasks - each produces a single versioned file
// ============================================================================

async function packageModern() {
    // Targeting modern TVs with native support and zero transpilation overhead
    const buildDir = 'dist/modern';
    const wgtName = `Litefin-${version}-Tizen-Modern.wgt`; // No transpilation

    copySignatures(buildDir);
    console.info(`Creating ${wgtName}...`);
    await createWgt(buildDir, wgtName);
}

async function packageNormal() {
    const buildDir = 'dist/normal';
    const wgtName = `Litefin-${version}-Tizen-Normal.wgt`; // Default Tizen Normal build

    copySignatures(buildDir);
    console.info(`Creating ${wgtName}...`);
    await createWgt(buildDir, wgtName);
}

/** Packaging task for the normal oblong Tizen variant */
async function packageNormalOblong() {
    const buildDir = 'dist/normal-oblong';
    // Use normal-oblong naming suffix for the Tizen wgt package file
    const wgtName = `Litefin-${version}-Tizen-Normal-Oblong.wgt`;

    // Copy digital signature files
    copySignatures(buildDir);
    console.info(`Creating ${wgtName}...`);
    // Create the widget archive
    await createWgt(buildDir, wgtName);
}

async function packageTest() {
    const buildDir = 'dist/normal';
    const wgtName = `Litefin-Tizen-Test.wgt`; // test output

    copySignatures(buildDir);
    console.info(`Creating ${wgtName}...`);
    await createWgt(buildDir, wgtName);
}

async function packageDebug() {
    // Debug build ships with source maps — use only for on-device debugging
    const buildDir = 'dist/debug';
    const wgtName = `Litefin-${version}-Tizen-Debug.wgt`;

    copySignatures(buildDir);
    console.info(`Creating ${wgtName}...`);
    await createWgt(buildDir, wgtName);
}

async function packageWebos() {
    // Default normal build shipped as WebOS IPK
    const buildDir = 'dist/normal';
    const ipkName = `Litefin-${version}-webOS-Normal.ipk`;

    console.info(`Creating ${ipkName}...`);
    await createIpk(buildDir, '.', ipkName);
}

async function packageWebosModern() {
    // Generate the modern target package for WebOS 6.0+ devices
    const buildDir = 'dist/modern';
    const ipkName = `Litefin-${version}-webOS-Modern.ipk`;

    console.info(`Creating ${ipkName}...`);
    await createIpk(buildDir, '.', ipkName);
}

async function packageWebosLegacy() {
    const buildDir = 'dist/legacy';
    const ipkName = `Litefin-${version}-webOS-Legacy.ipk`;

    console.info(`Creating ${ipkName}...`);
    await createIpk(buildDir, '.', ipkName);
}

async function packageWebosUltraLegacy() {
    const buildDir = 'dist/ultra-legacy';
    const ipkName = `Litefin-${version}-webOS-Ultra-Legacy.ipk`;

    console.info(`Creating ${ipkName}...`);
    await createIpk(buildDir, '.', ipkName, /* includeServices */ true);
}

async function packageWebosUltraLegacyNoService() {
    const buildDir = 'dist/ultra-legacy';
    const ipkName = `Litefin-${version}-webOS-Ultra-Legacy-NoService.ipk`;

    console.info(`Creating ${ipkName}...`);
    await createIpk(buildDir, '.', ipkName, /* includeServices */ false);
}

async function packageLegacy() {
    const buildDir = 'dist/legacy';
    const wgtName = `Litefin-${version}-Tizen-Legacy.wgt`;

    copySignatures(buildDir);
    console.info(`Creating ${wgtName}...`);
    await createWgt(buildDir, wgtName);
}

async function packageUltraLegacy() {
    const buildDir = 'dist/ultra-legacy';
    const wgtName = `Litefin-${version}-Tizen-Ultra-Legacy.wgt`;

    copySignatures(buildDir);
    console.info(`Creating ${wgtName}...`);
    await createWgt(buildDir, wgtName, /* includeServices */ true);
}

function markTrailerServiceUnavailable(buildDir) {
    const indexPath = path.join(buildDir, 'index.html');
    const html = readFileSync(indexPath, 'utf8');
    writeFileSync(indexPath, html.replace(/<html\b/i, '<html data-trailer-service="unavailable"'));
}

async function packageUltraLegacyNoService() {
    const buildDir = 'dist/ultra-legacy';
    const stagingDir = `${buildDir}-no-service-staging`;
    const wgtName = `Litefin-${version}-Tizen-Ultra-Legacy-NoService.wgt`;

    /*
     * Stage a dedicated copy so modifying config.xml for No-Service does NOT
     * mutate dist/ultra-legacy/config.xml used by standard packageUltraLegacy.
     */
    await del([stagingDir]);
    console.info(`Staging No-Service Ultra Legacy build: ${buildDir} → ${stagingDir}`);
    cpSync(buildDir, stagingDir, { recursive: true });

    /*
     * Ultra-legacy No Service targets Tizen / WebOS hardware without background service support
     * or where service/metadata/settings/eden_resume tags cause installation failures.
     * Strips <tizen:service>, use.preview metadata, preview privilege, eden_resume, and <tizen:setting>
     * from config.xml, and sets application id to 'LitefinApp.litefin' (lowercase) specifically
     * for the UL no-service Tizen build.
     */
    await stripServiceFromConfig(stagingDir, /* stripSetting */ true, 'LitefinApp.litefin');
    markTrailerServiceUnavailable(stagingDir);

    copySignatures(stagingDir);
    console.info(`Creating ${wgtName}...`);
    try {
        await createWgt(stagingDir, wgtName, /* includeServices */ false);
    } finally {
        await del([stagingDir]);
    }
}

// ============================================================================
// Sync task
// ============================================================================

async function syncVersion() {
    const fs = await import('fs');

    // Sync package.json
    const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
    if (pkg.version !== version) {
        console.info(`Syncing package.json version: ${pkg.version} -> ${version}`);
        pkg.version = version;
        fs.writeFileSync('./package.json', JSON.stringify(pkg, null, 4));
    } else {
        console.info('package.json version is already up to date');
    }

    // Sync appinfo.json (WebOS platform configuration)
    if (fs.existsSync('./appinfo.json')) {
        const appinfo = JSON.parse(fs.readFileSync('./appinfo.json', 'utf8'));
        if (appinfo.version !== version) {
            console.info(`Syncing appinfo.json version: ${appinfo.version} -> ${version}`);
            appinfo.version = version;
            fs.writeFileSync('./appinfo.json', JSON.stringify(appinfo, null, 4));
        } else {
            console.info('appinfo.json version is already up to date');
        }
    }

    // Sync src-tauri/tauri.conf.json (Desktop & Android Tauri application manifest)
    // Ensures the native Tauri build metadata aligns with Tizen config.xml
    if (fs.existsSync('./src-tauri/tauri.conf.json')) {
        const tauriConfig = JSON.parse(fs.readFileSync('./src-tauri/tauri.conf.json', 'utf8'));
        if (tauriConfig.version !== version) {
            console.info(`Syncing tauri.conf.json version: ${tauriConfig.version} -> ${version}`);
            tauriConfig.version = version;
            fs.writeFileSync('./src-tauri/tauri.conf.json', JSON.stringify(tauriConfig, null, 2) + '\n');
        } else {
            console.info('tauri.conf.json version is already up to date');
        }
    }

    // Sync server-plugin/Litefin.Web.csproj (.NET Jellyfin Server Plugin)
    // Synchronizes assembly metadata so plugin builds reflect current config.xml version
    if (fs.existsSync('./server-plugin/Litefin.Web.csproj')) {
        const csprojPath = './server-plugin/Litefin.Web.csproj';
        const csprojContent = fs.readFileSync(csprojPath, 'utf8');
        const assemblyVer = version.split('.').length === 3 ? `${version}.0` : version;

        const updatedCsproj = csprojContent
            .replace(/<Version>[^<]+<\/Version>/, `<Version>${version}</Version>`)
            .replace(/<AssemblyVersion>[^<]+<\/AssemblyVersion>/, `<AssemblyVersion>${assemblyVer}</AssemblyVersion>`)
            .replace(/<FileVersion>[^<]+<\/FileVersion>/, `<FileVersion>${assemblyVer}</FileVersion>`);

        if (updatedCsproj !== csprojContent) {
            console.info(`Syncing Litefin.Web.csproj version: -> ${version} (${assemblyVer})`);
            fs.writeFileSync(csprojPath, updatedCsproj, 'utf8');
        } else {
            console.info('Litefin.Web.csproj version is already up to date');
        }
    }

    // Automatically purge stale build artifacts from previous versions in root and cache
    cleanObsoleteArtifacts(version);
}

// ============================================================================
// Main tasks
// ============================================================================

// Build and package all versions (default for npm run package)
// Produces 6 WGT (Tizen) + 5 IPK (WebOS) in parallel
const buildPackage = gulp.series(
    syncVersion,
    cleanDist,
    gulp.parallel(cleanWgt, cleanIpk),
    webpackAll,
    gulp.parallel(
        // Tizen WGT
        packageModern,
        packageNormal,
        packageNormalOblong,
        packageLegacy,
        packageUltraLegacy,
        packageUltraLegacyNoService,
        // WebOS IPK
        packageWebosModern,
        packageWebos,
        packageWebosLegacy,
        packageWebosUltraLegacy,
        packageWebosUltraLegacyNoService
    )
);

// Build and package all Tizen variants
const buildPackageTizen = gulp.series(
    syncVersion,
    cleanDist,
    cleanWgt,
    webpackAll,
    gulp.parallel(
        packageModern,
        packageNormal,
        packageNormalOblong,
        packageLegacy,
        packageUltraLegacy,
        packageUltraLegacyNoService
    )
);

// Build and package all WebOS variants
const buildPackageWebosAll = gulp.series(
    syncVersion,
    cleanDist,
    cleanIpk,
    webpackAll,
    gulp.parallel(
        packageWebosModern,
        packageWebos,
        packageWebosLegacy,
        packageWebosUltraLegacy,
        packageWebosUltraLegacyNoService
    )
);

// Individual Tizen build+package tasks
const buildPackageModern = gulp.series(syncVersion, cleanDist, cleanWgt, webpackModern, packageModern);
const buildPackageNormal = gulp.series(syncVersion, cleanDist, cleanWgt, webpackNormal, packageNormal);
const buildPackageNormalOblong = gulp.series(
    syncVersion,
    cleanDist,
    cleanWgt,
    webpackNormalOblong,
    packageNormalOblong
);
const buildPackageTest = gulp.series(syncVersion, cleanDist, cleanWgt, webpackNormal, packageTest);
const buildPackageLegacy = gulp.series(syncVersion, cleanDist, cleanWgt, webpackLegacy, packageLegacy);
const buildPackageUltraLegacy = gulp.series(syncVersion, cleanDist, cleanWgt, webpackUltraLegacy, packageUltraLegacy);
const buildPackageUltraLegacyNoService = gulp.series(
    syncVersion,
    cleanDist,
    cleanWgt,
    webpackUltraLegacy,
    packageUltraLegacyNoService
);
const buildPackageDebug = gulp.series(syncVersion, cleanWgt, webpackDebug, packageDebug);

// Individual WebOS build+package tasks
const buildPackageWebos = gulp.series(syncVersion, cleanDist, cleanIpk, webpackNormal, packageWebos);
const buildPackageWebosModern = gulp.series(syncVersion, cleanDist, cleanIpk, webpackModern, packageWebosModern);
const buildPackageWebosLegacy = gulp.series(syncVersion, cleanDist, cleanIpk, webpackLegacy, packageWebosLegacy);
const buildPackageWebosUltraLegacy = gulp.series(
    syncVersion,
    cleanDist,
    cleanIpk,
    webpackUltraLegacy,
    packageWebosUltraLegacy
);
const buildPackageWebosUltraLegacyNoService = gulp.series(
    syncVersion,
    cleanDist,
    cleanIpk,
    webpackUltraLegacy,
    packageWebosUltraLegacyNoService
);

// Combined Tizen + WebOS build+package tasks
const buildPackageCombinedModern = gulp.series(
    syncVersion,
    cleanDist,
    gulp.parallel(cleanWgt, cleanIpk),
    webpackModern,
    gulp.parallel(packageModern, packageWebosModern)
);
const buildPackageCombinedNormal = gulp.series(
    syncVersion,
    cleanDist,
    gulp.parallel(cleanWgt, cleanIpk),
    webpackNormal,
    gulp.parallel(packageNormal, packageWebos)
);
const buildPackageCombinedLegacy = gulp.series(
    syncVersion,
    cleanDist,
    gulp.parallel(cleanWgt, cleanIpk),
    webpackLegacy,
    gulp.parallel(packageLegacy, packageWebosLegacy)
);
const buildPackageCombinedUltraLegacy = gulp.series(
    syncVersion,
    cleanDist,
    gulp.parallel(cleanWgt, cleanIpk),
    webpackUltraLegacy,
    gulp.parallel(packageUltraLegacy, packageWebosUltraLegacy)
);
const buildPackageCombinedUltraLegacyNoService = gulp.series(
    syncVersion,
    cleanDist,
    gulp.parallel(cleanWgt, cleanIpk),
    webpackUltraLegacy,
    gulp.parallel(packageUltraLegacyNoService, packageWebosUltraLegacyNoService)
);

// Just build (no packaging)
const build = gulp.series(syncVersion, cleanDist, webpackAll);
const buildModern = gulp.series(syncVersion, cleanDist, webpackModern);
const buildNormal = gulp.series(syncVersion, cleanDist, webpackNormal);
const buildNormalOblong = gulp.series(syncVersion, cleanDist, webpackNormalOblong);
const buildLegacy = gulp.series(syncVersion, cleanDist, webpackLegacy);
const buildUltraLegacy = gulp.series(syncVersion, cleanDist, webpackUltraLegacy);
const buildDebug = gulp.series(syncVersion, webpackDebug);

export {
    clean,
    cleanDist,
    cleanWgt,
    cleanIpk,
    cleanTauri,
    cleanObsoleteArtifacts,
    moveTauriOutputs,
    webpackModern,
    webpackNormal,
    webpackNormalOblong,
    webpackLegacy,
    webpackUltraLegacy,
    webpackDebug,
    webpackAll,
    syncVersion,
    // Tizen WGT packaging
    packageModern,
    packageNormal,
    packageNormalOblong,
    packageTest,
    packageLegacy,
    packageUltraLegacy,
    packageUltraLegacyNoService,
    packageDebug,
    // WebOS IPK packaging
    packageWebos,
    packageWebosModern,
    packageWebosLegacy,
    packageWebosUltraLegacy,
    packageWebosUltraLegacyNoService,
    // Tizen build+package
    buildPackage,
    buildPackageTizen,
    buildPackageModern,
    buildPackageNormal,
    buildPackageNormalOblong,
    buildPackageTest,
    buildPackageLegacy,
    buildPackageUltraLegacy,
    buildPackageUltraLegacyNoService,
    buildPackageDebug,
    // WebOS build+package
    buildPackageWebos,
    buildPackageWebosAll,
    buildPackageWebosModern,
    buildPackageWebosLegacy,
    buildPackageWebosUltraLegacy,
    buildPackageWebosUltraLegacyNoService,
    // Combined Tizen + WebOS build+package
    buildPackageCombinedModern,
    buildPackageCombinedNormal,
    buildPackageCombinedLegacy,
    buildPackageCombinedUltraLegacy,
    buildPackageCombinedUltraLegacyNoService,
    // Build only
    build,
    buildModern,
    buildNormal,
    buildNormalOblong,
    buildLegacy,
    buildUltraLegacy,
    buildDebug
};

export default buildPackage;
