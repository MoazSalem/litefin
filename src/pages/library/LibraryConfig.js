import { logger } from '../../utils/Logger.js';

export const log = logger.create('Library');

// _gridScrollTop marker: a scroll happened, read the position when it is needed
export const GRID_SCROLL_READ_LATER = -1;
