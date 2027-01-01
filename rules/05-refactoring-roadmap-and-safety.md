# Litefin Refactoring Roadmap & Zero-Regression Safety Protocol

## 1. Strategic Principles of the Great Refactor
Refactoring a codebase that targets 12 years of Smart TV platforms with single-core ARM CPUs and tight memory budgets cannot be done as a "big bang" rewrite. A single subtle regression in event handling, DOM recycling, or transpilation can crash ultra-legacy devices or cause severe memory leaks.

### The Five Golden Refactoring Laws
1. **Preserve Exact Behavioral Equivalence:**
   Do NOT alter user-facing behavior, keyboard mappings, UI styling, or API contracts while refactoring. Structural refactoring and feature additions must never be combined in the same commit.
2. **The Strangler Fig & Facade Pattern:**
   When decomposing a monolithic class (such as `SettingsPage` or `ApiClient`), keep the original class entry point intact. The original class becomes a thin facade that delegates calls to the newly extracted sub-modules:
   ```javascript
   // ApiClient.js remains the public interface, delegating to specialized services
   import { AuthService } from './services/AuthService.js';
   import { ItemsService } from './services/ItemsService.js';
   ```
3. **Atomic, Verifiable Steps:**
   Extract one subsystem at a time (e.g., a single tab in `SettingsPage`, or a single modal in `LibraryPage`). Verify test passes before proceeding to the next piece.
4. **No Phantom Dependencies:**
   Never invent new helper abstractions or base classes when existing services already exist. Reference [`src/utils/`](src/utils/), [`src/ui/`](src/ui/), and [`src/core/`](src/core/).
5. **CSS Freeze (Styles Kept to the Very End):**
   Do NOT touch, rename, or split stylesheets during JS architectural decomposition. Changing CSS in ultra-legacy TV runtimes causes brittle cascading failures in layout calculations, vendor prefixes, and spatial navigation math. All CSS remains frozen until all functional extractions are complete.

---

## 2. Phased Refactoring Roadmap

Phases 1 and 4 are complete. The Phase 2 code changes are complete. On-device verification remains open. Phases 3 and 5 remain pending.

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Settings | Complete |
| 2 | Home, Discover and Library | Refactored, device checks pending |
| 3 | API client | Pending |
| 4 | Media and person details | Complete |
| 5 | Player and OSD | Pending |

### Phase 1: Settings (complete)

Use the [Settings re-export](../src/pages/SettingsPage.js) and [tab modules](../src/pages/settings/tabs/) as the precedent for stable imports and small, independently owned features.

### Phase 2: Home, Discover and Library

**Home checkpoint.** Steps 0–2 are implemented in [Home](../src/pages/home/HomePage.js) and [BrowseRow](../src/pages/browse/shared/BrowseRow.js). The baseline passed 1,710 tests. After extraction, all 1,717 tests passed on the full rerun. Modern, normal, legacy and ultra-legacy compiled before and after. The [Home behavior tests](../tests/HomeSections.test.js) cover focus transfer, hero restoration, collection fallbacks and subscription cleanup with simulated services. Physical remote, touch and on-device memory checks remain open.

**Discover checkpoint.** Step 3 is implemented in [Discover](../src/pages/discover/DiscoverPage.js). [DiscoverRows](../src/pages/discover/DiscoverRows.js) shares the Home template and indexed navigation callbacks. All eight [Discover page tests](../tests/DiscoverPage.test.js) passed against the original and extracted implementations using simulated services and DOM. The full suite passed before and after (1,717 and 1,725 tests). All four TV builds compiled both times. Live Seerr, physical remote, touch and device memory checks remain open.

**Library checkpoint.** Steps 4 and 5 are implemented in [Library](../src/pages/library/LibraryPage.js). [LibraryRows](../src/pages/library/rows/LibraryRows.js) reuses the shared track while preserving separate virtual row and genre grid behavior. All 86 original method signatures remain. The ten [behavior tests](../tests/LibrarySections.test.js) passed on both versions with simulated device services. A separate test checks the route export and stylesheet order. The full suite passed before and after (1,725 and 1,736 tests). Modern, normal, legacy and ultra-legacy builds compiled both times.

**Phase 2 closeout.** Automated checks passed for all three pages. Physical remote and touch navigation, live Jellyfin and Seerr sessions, and device memory checks after repeated navigation remain unverified.

**Goal.** Remove repeated row presentation and focus logic. Give each page a small lifecycle coordinator and a clear owner for each feature. Performance work is complete for this scope. Keep stylesheets, markup, navigation algorithms, rendering, request order, caching, timing and loading thresholds unchanged. No CSS moves, new pooling, tuning or feature changes.

#### What belongs together

| Existing code | Share | Keep local |
| --- | --- | --- |
| [Home](../src/pages/home/HomeRow.js) `_renderRow` and [Discover](../src/pages/discover/DiscoverRows.js) `_renderAndMountRow` | Title and track template, horizontal movement from `data-virtual-index`, vertical re-entry at the current card | Title escaping, section creation and insertion, sizing, labels, card context, registry entries, restoration and links between rows |
| [Library](../src/pages/library/rows/LibraryRows.js) `_renderHorizontalRows` | Suggestions and Upcoming reuse the inner `.row-items` and `.row-items-track` template | Headers, 12-item slice, sizing, selectors and focus registration. Genres and MusicGenres render a grid with actionable headers. Keep them separate from virtual rows. |
| All three pages | Continue using `VirtualCardRow`, `CardRenderer`, `bindMediaActions`, `focusManager` and `lazyLoader` | Data sources, click and play actions, cache keys, loading triggers, ready signals and teardown order |

Follow the [Details row example](../src/pages/details/media/MediaRow.js) for composition. Its mount helper expects existing sections and a keyed row object, and its focus callbacks synchronize the index immediately. The browse pages have different contracts. Keep Details unchanged.

Put shared functions in `src/pages/browse/shared/`. Keep them independent of providers and page instances. Pass a list ID to the track template and a virtual row to the focus callback factory. Let callers supply already formatted titles and register their own sections. Avoid a base page, a second virtualizer or a switch on page name.

#### Extraction order

Each numbered step can span several commits. Move one responsibility per commit and apply section 3 before continuing. Keep the original default exports as re-export facades when relocating implementations into `src/pages/home/`, `discover/` and `library/`. Preserve [App.js](../src/core/App.js) proxy methods, routes, lazy imports, chunk names and stylesheet load order. Target at most 250 lines per finished coordinator and 400 per extracted file. Split by responsibility, never by copying the whole page into a helper.

0. **Record the baseline.** Run section 3 on the unchanged tree and record existing failures. Find tests that read the three page files directly. Move each source assertion to its owning module in the same commit as the code. Keep import and route checks on the original entry points. Capture representative rendered rows, focus section options and navigation state for comparison.
1. **Start with one Home row.** Extract the title and track template plus the indexed move and vertical entry callbacks from `_renderRow`. Test missing indices, edge fallback, connected cards and rebuilding a missing window. Keep skeleton replacement, measurement after insertion, `onRestoreIndex`, focus transfer and `_relinkAdjacentSections` in Home. Verify both fresh and cached rows before changing Discover.
2. **Finish the Home split.** Move descriptor builders by source, keeping recommendations and Home Screen Sections with their existing providers. Separate the skeleton and deferred loading pipeline from row mounting and replacement. Reuse `HomeRowPrefetch`. Extract hero setup, dynamic library thumbnails, delegated actions, focus restoration, cache snapshots and playback reconciliation independently. Keep startup, splash dismissal, server-ready retries, suspend, resume and destruction coordinated by the page.
3. **Migrate Discover.** Replace the matching template and callbacks with the Home extractions. Keep `discover/DiscoverRowSet.js` responsible for slider definitions and fallback. Isolate batch loading and observer cleanup, row insertion and navigation, then cache and restoration. Preserve escaped titles, definition order when requests finish out of order, skipped empty rows, last-row loading and the existing restore path. Do not add Home's restore callback.
4. **Migrate Library rows.** Separate horizontal rows from genre grids first. Reuse the track template only where output matches. Library syncs on `focusin`, calls `handleMove(direction)` without an explicit index and refreshes the window on vertical entry. Preserve both `library-row-N` for virtual cards and `row-N` for registered sections. Check headers, empty states and transitions to tabs, controls, sidebar and pagination.
5. **Finish Library independently.** Extract view preferences and query building, then data loading by view, including Seerr catalog calls. Separate tabs, alpha picker, sort, filter and view dialogs. Finally isolate existing grid rendering, window management, poster resume and pagination in small modules. Keep the current direct and infinite paths intact. Keep state in one owner per concern and pass results to renderers. No grid logic belongs in the shared row functions.
6. **Close out.** Remove superseded implementations and temporary forwarding methods after checking callers. Compare the baseline with the final facades. Check that each timer, observer, subscription and focus registration has one cleanup owner. Suspend must retain resumable state. Destruction must release it after required snapshots.

#### Acceptance checks

- **Home** — exercise initial focus, skeleton-to-card handoff, hero and sidebar boundaries, merged Resume and Next Up, plugin rows, server startup, playback return and soft refresh. Retain coverage in `HomeInitialFocus`, `HomeServerStarting503`, `HomeRowPrefetchMergedRows` and `HomePageIdleBatching`.
- **Discover** — cover configured and fallback rows, empty and failed batches, rapid D-pad movement, loading at the bottom, opening Seerr details and Back to the same card. Add row behavior tests alongside existing `SeerrCatalog` coverage.
- **Library** — switch among Suggestions, Upcoming, Genres, MusicGenres and regular grids. Check genre drill-down, filters, modal return, alphabet jumps, page-size changes and playback return. Preserve `LibraryDirectProgressiveLoading`, `LibraryRowRecyclingOptimization`, `LibraryPaginationCategory` and `LibraryResumePreservation` assertions.
- **Across pages** — compare DOM order, IDs, classes, data attributes and focus targets. Repeat entry, exit and Back with requests in flight. Check remote, pointer and touch where available. Record any unverified device checks.


### Phase 3: API Client Domain Service Extraction (pending)
- **Target:** [`src/api/ApiClient.js`](src/api/ApiClient.js) (3,341 lines -> < 250 lines facade).
- **Goal:** Decouple backend requests into focused, typed domain services.
- **Milestones:**
  1. Extract `ApiClientCore.js` (HTTP transport, auth headers, retry watchdog).
  2. Extract domain services: `AuthService.js`, `ItemsService.js`, `PlaybackService.js`, `LiveTvService.js`, `LibraryService.js`, `ServerService.js`, `SyncPlayService.js`.
  3. Ensure `ApiClient.js` re-exports all methods as a facade for complete backward compatibility.

### Phase 4: Shared Media and Person Details (complete)

Keep the four original entry points (`DetailsPage`, `PersonPage`, `SeerrDetailsPage`, `SeerrPersonPage`) as re-export facades, following [Settings](../src/pages/SettingsPage.js). Keep the existing routes, lazy chunks and stylesheet imports. The profile picker owns authentication and stays separate. Remaining Settings cleanup and eventual CSS work are independent follow-ups.

Compose two layouts under `src/pages/details/`. Keep common behavior in `shared/`, presentation in `media/` and `person/`, and source-specific loading, actions and navigation in `jellyfin/` and `seerr/`. Keep provider dependencies out of shared modules. Reuse existing utilities, VirtualCardRow, MediaGrid, MediaPlayback, DescriptionModal and SeerrDownloadPoller. Aim for page orchestrators under 250 lines and a hard limit of 400 lines per extracted file.

0. **Baseline.** Record test and build results. Capture template output across layout and tooltip settings. Move source-based tests to the responsible modules with each extraction and preserve their assertions.
1. **Common behavior.** Share overview visibility and labels, backdrop markup, tooltip positioning and disposal. Preserve touch handling, each initial focus target and each page's overflow navigation.
2. **People.** Share the person shell, biography and filmography switcher. Keep Jellyfin artists, appearances and administration separate from Seerr credits, image proxy handling and grid filtering.
3. **Media.** Share layout selection, hero structure, metadata presentation and compatible virtual row mechanics. Preserve exact IDs, classes, element order and rendered content.
4. **Seerr.** Isolate availability, request and watchlist actions, season state, ratings, status polling and focus restoration. Confirm background updates leave focused buttons stable.
5. **Jellyfin.** Separate data loading, images, metadata, rows, actions, playback and track selection. Check seasons, episodes, music, playlists, collections, games, resume and adjacent navigation.
6. **Lifecycle.** Verify D-pad, Back, modal return, scroll restoration, subscription disposal and repeated entry/exit. Preserve the ordering of row mounting, `markReady()`, `details:ready` and player prewarming.

Apply section 3 at each extraction. Compare rendered output with the baseline and test actual remote and touch navigation where available. Record unverified device checks explicitly. Keep feature changes and CSS out of this phase.

### Phase 5: Player Engine & OSD Subsystem Modularization (pending)
- **Targets:**
  - [`src/pages/PlayerPage.js`](src/pages/PlayerPage.js) (5,026 lines).
  - [`src/player/osd/OSDController.js`](src/player/osd/OSDController.js) (5,014 lines).
  - [`src/player/core/JellyfinPlayer.js`](src/player/core/JellyfinPlayer.js) (4,833 lines).
- **Safety Precondition:** Player changes require verification against the 20+ player test suites in `tests/`.
- **Milestones:**
  1. Decouple `OSDController` into `TimelineScrubController.js`, `FocusOverlayController.js`, and `OSDState.js`.
  2. Extract playback session watchdogs and network auto-recovery from `PlayerPage` into `PlaybackSessionController.js`.
  3. Keep hardware backends (`TizenAVPlayer`, `WebOSPlayer`, `MoviVideoPlayer`, `HtmlVideoPlayer`) strictly isolated behind the player abstraction layer.

---

## 3. Verification Protocol
After every extracted module:
1. **Unit & Integration Regression Suite:**
   Run tests: `npm test` (`node --test tests/*.test.js`).
2. **Build Integrity Verification:**
   Ensure Webpack builds compile cleanly across all tiers:
   - Modern tier (`build:modern`)
   - Normal tier (`build:normal`)
   - Legacy tier (`build:legacy`)
   - Ultra-legacy tier (`serve:ultra-legacy` dry run)
3. **Memory & Listener Leak Audit:**
   Verify that transitioning into and out of the refactored page leaves zero lingering listeners, intervals, or DOM nodes in detached state.
