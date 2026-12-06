// One tab of a session edits settings at a time. Tabs share the session,
// and with it rpcd's staged changes and the names of staged adds; two tabs
// editing at once can't tell their changes apart. The other tabs show
// settings read-only, and can take over ("Edit here"): the editing tab is
// told, drops its unsaved edits and becomes read-only.
//
// With the Web Locks API (secure contexts: https, localhost) the lock is
// held for the tab's lifetime. Without it (plain http), tabs claim editing
// over a BroadcastChannel: a new tab asks; if no tab edits, the tabs asking
// claim, and the lowest random id wins; a claim afterwards ("Edit here")
// makes the others read-only. Without either, every tab edits.
//
// When the editing tab closes (or reloads), a read-only tab takes over
// only if it's on screen: a reloaded tab gets editing back, not a tab in
// the background, which waits for a click.

import type { Visibility } from './controllers.ts';
import { Store } from './client.ts';

// what's used of navigator.locks
export interface LockManagerLike {
	request(name: string, options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
		callback: (lock: unknown) => Promise<void> | void): Promise<void>;
}

// what's used of BroadcastChannel
export interface ChannelLike {
	postMessage(message: unknown): void;
	addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void;
	removeEventListener(type: 'message', fn: (e: { data: unknown }) => void): void;
	close(): void;
}

export interface EditState {
	editing: boolean; // this tab may edit settings
	known: boolean;   // whether it may is decided
	taken: boolean;   // another tab took over editing from this one
}

type Message = { type: 'who' | 'claim' | 'editing' | 'free'; id: string };

export class EditLock extends Store<EditState> {
	#name: string;
	#locks?: LockManagerLike;
	#channel?: ChannelLike;
	#answerMs: number;
	#visible: () => boolean;
	#visibility?: Visibility;
	#unfollow?: () => void;
	#stopped = false;
	// Web Locks: the latest request (older ones' grants and rejections are
	// stale), what releases the held lock, the wait, a takeover under way
	#gen = 0;
	#release?: () => void;
	#waiting?: AbortController;
	#stealing = false;
	// BroadcastChannel: this tab's id, and the claims of a round under way
	#id = Math.random().toString(36).slice(2);
	#claims?: Set<string>;
	#heard = 0; // when another tab last said it edits (ms)
	#onMessage = (e: { data: unknown }) => this.#message(e.data as Message);

	// answerMs: how long tabs wait for answers and claims (channel);
	// visible: whether the tab is on screen, or visibility: that and when it
	// changes (followed while started: visibilityChanged)
	constructor(name: string, backend: {
		locks?: LockManagerLike; channel?: ChannelLike; answerMs?: number; visible?: () => boolean; visibility?: Visibility;
	}) {
		super({ editing: false, known: false, taken: false });
		this.#name = name;
		this.#locks = backend.locks;
		this.#channel = backend.locks ? undefined : backend.channel;
		this.#answerMs = backend.answerMs ?? 300;
		this.#visibility = backend.visibility;
		this.#visible = backend.visibility ? () => backend.visibility!.visible() : backend.visible ?? (() => true);
	}

	#set(s: Partial<EditState>) {
		this.patch(s);
	}

	start(): void {
		this.#unfollow = this.#visibility?.subscribe(() => this.visibilityChanged());
		if (this.#locks) this.#hold('try');
		else if (this.#channel) {
			this.#channel.addEventListener('message', this.#onMessage);
			this.#post('who');
			setTimeout(() => this.state.known || this.#round(), this.#answerMs);
		} else this.#set({ editing: true, known: true });
	}

	// "Edit here": this tab edits, the editing one stops
	takeOver(): void {
		if (this.#stopped || this.state.editing) return;
		if (this.#locks) {
			if (this.#stealing) return;
			this.#stealing = true;
			this.#hold('steal');
		} else if (this.#channel) this.#edit();
	}

	// the tab was shown or hidden: a read-only tab waits for the lock only
	// while it's on screen (over the channel: asks whether a tab edits, and
	// claims if none answers)
	visibilityChanged(): void {
		if (this.#stopped || this.state.editing || this.#stealing) return;
		if (this.#locks) {
			if (this.#visible() && !this.#waiting) this.#hold('wait');
			else if (!this.#visible() && this.#waiting) this.#waiting.abort();
		} else if (this.#channel && this.#visible() && !this.#claims) {
			const asked = Date.now();
			this.#post('who');
			setTimeout(() => {
				if (this.#heard < asked && this.#visible()) this.#round();
			}, this.#answerMs);
		}
	}

	stop(): void {
		this.#stopped = true;
		this.#unfollow?.();
		this.#unfollow = undefined;
		this.#release?.();
		this.#waiting?.abort();
		if (this.#channel) {
			if (this.state.editing) this.#post('free');
			this.#channel.removeEventListener('message', this.#onMessage);
			this.#channel.close();
		}
	}

	// --- Web Locks: try (hold it if free), wait for it, or take it
	#hold(how: 'try' | 'wait' | 'steal') {
		const gen = ++this.#gen;
		this.#waiting?.abort();
		const wait = how === 'wait' ? new AbortController() : undefined;
		this.#waiting = wait;
		const opts = how === 'try' ? { ifAvailable: true } : how === 'steal' ? { steal: true } : { signal: wait!.signal };
		this.#locks!.request(this.#name, opts, lock => {
			// a stale or unwanted grant goes back at once
			if (this.#stopped || gen !== this.#gen) return;
			if (!lock) {
				this.#set({ editing: false, known: true });
				if (this.#visible()) this.#hold('wait');
				return;
			}
			this.#waiting = undefined;
			this.#stealing = false;
			this.#set({ editing: true, known: true, taken: false });
			return new Promise<void>(r => (this.#release = r));
		}).catch(() => {
			// the wait called off, or the lock taken by another tab
			if (this.#stopped || gen !== this.#gen) return;
			this.#release = undefined;
			this.#waiting = undefined;
			this.#stealing = false;
			this.#set({ editing: false, known: true, taken: this.state.editing || this.state.taken });
			if (this.#visible()) this.#hold('wait');
		});
	}

	// --- BroadcastChannel
	#post(type: Message['type']) {
		this.#channel!.postMessage({ type, id: this.#id });
	}

	#edit() {
		this.#claims = undefined;
		this.#set({ editing: true, known: true, taken: false });
		this.#post('editing');
	}

	// nobody edits: claim, and see whose claim wins
	#round() {
		if (this.#stopped || this.#claims) return;
		this.#claims = new Set([this.#id]);
		this.#post('claim');
		setTimeout(() => {
			const claims = this.#claims;
			if (this.#stopped || !claims) return;
			this.#claims = undefined;
			if ([...claims].sort()[0] === this.#id) this.#edit();
			else this.#set({ known: true });
		}, this.#answerMs);
	}

	#message(m: Message) {
		if (this.#stopped || m.id === this.#id) return;
		switch (m.type) {
			case 'who':
				if (this.state.editing) this.#post('editing');
				break;
			case 'claim':
				if (this.state.editing) this.#post('editing');
				else this.#claims?.add(m.id);
				break;
			case 'editing':
				this.#heard = Date.now();
				this.#claims = undefined;
				this.#set({ editing: false, known: true, taken: this.state.editing || this.state.taken });
				break;
			case 'free':
				if (!this.state.editing && this.#visible()) this.#round();
		}
	}
}
