import { logger } from '../../utils/Logger.js';

export const log = logger.create('HomePage');

/**
 * How long (in ms) to cache homepage data for instant back-navigation.
 * 24 hours — cache lives in-memory (StateManager) so it's automatically
 * cleared on app restart/refresh. Explicitly cleared on metadata refresh
 * calls and settings changes that affect homepage display.
 */
export const PAGE_CACHE_TTL = 24 * 60 * 60 * 1000;

/**
 * Number of initial rows to load eagerly on first render before deferring the rest
 * to scroll/idle. Sliced directly from descriptors in the user's custom layout order.
 */
export const EAGER_ROW_COUNT = 6;

/**
 * Maximum total rows to mount eagerly when additional rows have pre-fetched
 * or cached items in memory (e.g. /Litefin/Items/Latest rows), preventing
 * post-splash scroll hitches while keeping huge multi-library instances bounded.
 */
export const EAGER_PREFETCH_CAP = 10;
