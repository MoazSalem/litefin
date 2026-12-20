import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/*
 * ============================================================================
 * PLAYER MODAL LAYERING REGRESSION SUITE
 * ============================================================================
 * OSD modal dialogs must not mount inside .osd-overlays. That container is
 * nested under .player-osd, which creates a stacking context at z-index 100,
 * below the subtitle overlay (z-index 150). Mounting modals at the root (or
 * the visible local player) keeps their z-index above subtitles.
 * ============================================================================
 */

const baseMenuModals = [
    'src/player/osd/SubtitleDownloadModal.js',
    'src/player/osd/PlayerMediaInfoModal.js',
    'src/player/osd/ConfirmExitModal.js',
    'src/player/osd/DescriptionModal.js',
    'src/player/osd/ChaptersModal.js',
    'src/player/osd/QueueModal.js'
];

test('Player modal dialogs mount outside .osd-overlays so they stack above subtitles', () => {
    for (const file of baseMenuModals) {
        const source = readFileSync(file, 'utf8');
        assert.ok(
            !source.includes("querySelector('.osd-overlays')") && !source.includes('querySelector(".osd-overlays")'),
            `${file} must not mount its modal inside .osd-overlays`
        );
        assert.match(
            source,
            /this\.\$el = overlay;\s*this\.mountMenuOverlay\(\);/,
            `${file} must assign $el and use BaseMenu.mountMenuOverlay()`
        );
    }

    const lyricsSource = readFileSync('src/player/osd/LyricsModal.js', 'utf8');
    assert.ok(
        !lyricsSource.includes("querySelector('.osd-overlays')"),
        'LyricsModal must not mount inside .osd-overlays'
    );
    assert.match(
        lyricsSource,
        /const host = this\.osdController\._config\?\.localPlayback && this\.osdController\._playerPage\?\.el;\s*\(host \|\| document\.body\)\.appendChild\(this\.el\);/,
        'LyricsModal must mount at the root or visible local player layer'
    );
});

test('Player modal overlay CSS positions them above the subtitle layer', () => {
    const playerModals = readFileSync('src/styles/player-modals.css', 'utf8');
    const descriptionModal = readFileSync('src/styles/description-modal.css', 'utf8');
    const playerOsd = readFileSync('src/styles/player-osd.css', 'utf8');

    assert.match(
        playerModals,
        /\.chapters-modal-overlay,\s*\.queue-modal-overlay\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*9999;/s,
        'Chapters/Queue overlays must be fixed full-screen modals above subtitles'
    );
    assert.match(
        playerModals,
        /\.confirm-exit-overlay\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*10000;/s,
        'Confirm exit overlay must be fixed full-screen above subtitles'
    );
    assert.match(
        descriptionModal,
        /\.description-modal-overlay\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*9999;/s,
        'Description overlay must be fixed full-screen above subtitles'
    );
    assert.match(
        playerOsd,
        /\.lyrics-modal\s*\{[^}]*z-index:\s*10000;/s,
        'Lyrics modal must stack above the player page and subtitles'
    );
});
