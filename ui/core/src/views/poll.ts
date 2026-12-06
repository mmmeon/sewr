// How often a client may poll the pages that cost the router most: never
// more often than the web pages do, however short a client's interval.

import { ROUTING_POLL_MS } from './routing.ts';

export const MIN_POLL_MS = {
	routing: ROUTING_POLL_MS, // the routes and neighbour tables
} as const;

// the interval for a page, from the one a client wants
export const pollInterval = (page: keyof typeof MIN_POLL_MS, wantedMs: number) => Math.max(wantedMs, MIN_POLL_MS[page]);
