// The Backup page's raw flash section, only where the router has /proc/mtd
// (no partitions: no section): each partition /proc/mtd lists, with its
// size and whether it's mounted, downloaded whole as LuCI's "Save mtdblock
// contents" does, one at a time; those the router can't read listed as
// such. Saved where the client keeps files (the web: a download; the
// terminal: a local file, written as it comes). Read only: sewr never
// writes flash.

import { type FlashPartition, flashNote, loadFlash, downloadFlash } from '../flash.ts';
import type { Ubus } from '../client.ts';
import { callError, methodMissing } from '../errors.ts';
import { sizeText } from '../format.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

export const FLASH_TITLE = () => t('sewr.core.views.backup-flash.title', 'Raw flash (for professionals)');
export const FLASH_WORDS = {
	// a partition's button (the one downloading: Stop)
	download: (index: number) => t('sewr.core.views.backup-flash.download_partition', 'Download {partition}', { partition: `mtd${index}` }),
	get stop() { return t('sewr.core.views.backup-flash.stop', 'Stop the download'); },
	get stopped() { return protect('error', t('sewr.core.views.backup-flash.stopped', 'Stopped: nothing was saved.')); },
	get leave() { return protect('warning', t('sewr.core.views.backup-flash.leave', 'A flash partition is downloading: leaving stops it, and nothing is saved.')); },
	downloading: (n: number) => protect('state', t('sewr.core.views.backup-flash.downloading', 'Downloading… {size}', { size: sizeText(n) })),
	get saving() { return t('sewr.core.common.saving', 'Saving…'); },
	get unreadable() { return t('sewr.core.views.backup-flash.unreadable', 'not readable here'); },
	get noRead() { return t('sewr.core.views.backup-flash.no_read', 'Your account may list the partitions but not download them (the private-sewr-secret-backup group).'); },
};

// a partition's line: its name, and its size and state
export const flashRowText = (p: FlashPartition) => ({
	name: `mtd${p.index}: ${p.name}`,
	detail: t('sewr.core.views.backup-flash.row_detail', '{mounted, select, rw {{size}, mounted read-write} ro {{size}, mounted read-only} other {{size}}}', { size: sizeText(p.size), mounted: p.mounted ?? 'no' }),
});

export const flashSavedText = (name: string, size: number) => protect('state', t('sewr.core.views.backup-flash.saved', 'Saved {name} ({size}).', { name, size: sizeText(size) }));
export const flashErrorText = (index: number, why: string) => t('sewr.core.views.backup-flash.download_error', 'Couldn\'t download mtd{index}: {why}', { index, why });
export const flashLoadErrorText = (why: string) => t('sewr.core.views.backup-flash.load_error', 'Can\'t list the flash partitions: {why}', { why });

// Where a download goes, as it comes: each chunk written, then the file
// finished (its name or path, as said after), or removed (failed, stopped).
export interface FlashSink {
	write: (chunk: Uint8Array) => Promise<void> | void;
	close: () => Promise<string> | string;
	discard: () => Promise<void> | void;
}

interface FlashState {
	partitions?: FlashPartition[];
	absent?: true;          // the router has no flash_list (an older sewr, or the demo)
	loadError?: string;
	running?: number;       // the index of the one downloading
	phase: 'idle' | 'downloading' | 'saving';
	progress: number;
	done?: { index: number; name: string; size: number };
	error?: { index: number; text: string };
}

export class FlashBackup extends PageActions<FlashState> {
	#abort?: AbortController;
	#cancelled?: AbortController;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { phase: 'idle', progress: 0 }, on);
	}

	override stop(): void {
		this.#abort?.abort();
		super.stop();
	}

	load = async (): Promise<void> => {
		await this.guard(async () => {
			try {
				this.set({ partitions: await loadFlash(this.ubus), loadError: undefined, absent: undefined });
			} catch (e) {
				if (methodMissing(e)) return this.set({ absent: true, loadError: undefined });
				throw e;
			}
		}, e => ({ loadError: callError(e) }));
	};

	// what's said of the last one, gone
	clear = (): void => this.set({ done: undefined, error: undefined });

	// The download under way stopped between chunks (its file removed),
	// the page staying as it is: said as stopped.
	cancel = (): void => {
		if (this.state.running === undefined || !this.#abort) return;
		this.#cancelled = this.#abort;
		this.#abort.abort();
	};

	// Downloads partition index into what open gives (the client's: asked
	// for once it's sure to start); one at a time. open may say no
	// (undefined: nothing started, nothing said). true once saved.
	run = async (index: number, open: (p: FlashPartition) => Promise<FlashSink | undefined> | FlashSink | undefined): Promise<boolean> => {
		const p = this.state.partitions?.find(x => x.index === index);
		if (this.stopped || this.state.running !== undefined || !p) return false;
		if (!p.readable) {
			this.set({ done: undefined, error: { index, text: flashErrorText(index, flashNote(p)!) } });
			return false;
		}
		this.set({ running: index, phase: 'downloading', progress: 0, done: undefined, error: undefined });
		const ctl = new AbortController();
		this.#abort = ctl;
		let sink: FlashSink | undefined;
		let saved = false;
		try {
			await this.guard(async () => {
				sink = await open(p);
				if (!sink) return this.set({ running: undefined, phase: 'idle' });
				const to = sink;
				let name: string;
				try {
					await downloadFlash(this.ubus, p, { write: c => to.write(c), progress: progress => this.set({ progress }), signal: ctl.signal });
					ctl.signal.throwIfAborted();
					this.set({ phase: 'saving' });
					name = await to.close();
					sink = undefined;
				} catch (e) {
					// what was written goes before the failure (or the stop) is said
					sink = undefined;
					await Promise.resolve(to.discard()).catch(() => undefined);
					throw e;
				}
				saved = true;
				this.set({ running: undefined, phase: 'idle', done: { index, name, size: p.size } });
			}, e => ({ running: undefined, phase: 'idle', error: { index, text: this.#cancelled === ctl ? FLASH_WORDS.stopped : flashErrorText(index, callError(e)) } }), { running: undefined, phase: 'idle' });
			return saved;
		} finally {
			if (sink) await Promise.resolve(sink.discard()).catch(() => undefined);
			if (this.#abort === ctl) this.#abort = undefined;
		}
	};
}

// a partition's button: Download, or Stop for the one downloading
export const flashButtonText = (s: Pick<FlashState, 'running'>, index: number) => (s.running === index ? FLASH_WORDS.stop : FLASH_WORDS.download(index));
// how far the one downloading is (undefined: another, or none)
export const flashProgressText = (s: Pick<FlashState, 'running' | 'phase' | 'progress'>, index: number) =>
	(s.running !== index ? undefined : s.phase === 'saving' ? FLASH_WORDS.saving : FLASH_WORDS.downloading(s.progress));
