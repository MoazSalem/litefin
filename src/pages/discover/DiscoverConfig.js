import { logger } from '../../utils/Logger.js';

export const log = logger.create('DiscoverPage');
// Also the fallback cursor for older snapshots without a saved row index.
export const INITIAL_ROW_COUNT = 3;
