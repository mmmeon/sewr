// A page's code loaded before it's opened: when its link (or a search
// result) is hovered or focused, the client starts the import navigation
// will ask for. Once per page; a failure says nothing (opening the page
// loads it again and reports as it does), and it is tried again at the
// next hover. The pointer's own touch emulation doesn't preload: a tap's
// pointerover comes with its click, so it would only start what the click
// starts.

// the page's loader, or undefined for a page the session can't open (or
// that's unknown): nothing is started for it
export type PageLoader = () => Promise<unknown>;

export function pagePreloader(): (path: string, load: PageLoader | undefined) => void {
	const started = new Set<string>();
	return (path, load) => {
		if (!load || started.has(path)) return;
		started.add(path);
		// the loader is the navigation's, so a load under way is shared
		load().then(() => {}, () => started.delete(path));
	};
}

// whether a pointer or focus event is one to preload for: not a touch's
export const preloadsOn = (e: { pointerType?: string }): boolean => e.pointerType !== 'touch';
