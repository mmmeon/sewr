// A JSON value in localStorage (or the given storage: sessionStorage for
// the tab's own). Storage can be unavailable (private windows, blocked
// site data, full; even reading the property can throw): then nothing is
// kept, get() finds nothing and set() returns false.

export function stored<T>(key: string, area: () => Storage = () => localStorage) {
	return {
		get(): T | undefined {
			try {
				return JSON.parse(area().getItem(key) ?? 'null') ?? undefined;
			} catch {
				return undefined;
			}
		},
		set(v: T | undefined): boolean {
			try {
				if (v === undefined) area().removeItem(key);
				else area().setItem(key, JSON.stringify(v));
				return true;
			} catch {
				return false;
			}
		},
	};
}

// localStorage's keys, for pruning (none if it's unavailable)
export const localKeys = {
	keys(): string[] {
		try {
			return Object.keys(localStorage);
		} catch {
			return [];
		}
	},
	get: (key: string) => {
		try {
			return localStorage.getItem(key);
		} catch {
			return null;
		}
	},
	remove: (key: string) => {
		try {
			localStorage.removeItem(key);
		} catch {
			// nothing to remove
		}
	},
};

// the pages the search opened last (use-search.ts), newest first; cleared on the settings page
export const recentSearches = stored<string[]>('sewr.search.recent');
