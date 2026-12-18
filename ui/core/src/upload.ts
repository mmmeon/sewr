// What's said of an upload's limits; uploading itself is the client's
// (client.ts: uploadChunks, upload_info).

import { refusal, UbusError, UbusStatus } from './client.ts';
import { sizeText } from './format.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { fixed } from './intl.ts';

// A limit ("at most …"): whole units as such (128 MiB, 1 GiB), others
// rounded down, never shown as more than it is (1 MiB - 1 is 1023 KiB);
// undefined for none (0 or less, or not a number)
export function limitText(n: number): string | undefined {
	if (!Number.isFinite(n) || n <= 0) return undefined;
	const unit = (size: number, name: string) => {
		const v = n / size;
		return Number.isInteger(v) ? `${v} ${name}` : `${fixed((Math.floor(v * 10) / 10), 1)} ${name}`;
	};
	if (n >= 1073741824) return unit(1073741824, 'GiB');
	if (n >= 1048576) return unit(1048576, 'MiB');
	if (n >= 1024) return `${Math.floor(n / 1024)} KiB`;
	return t('sewr.core.format.bytes', '{bytes} bytes', { bytes: Math.floor(n) });
}
// " (at most …)" for a limit, nothing without one
// the most, for a message's {max, select, none {…} other {… (at most {max})}}
export const atMost = (n: number) => {
	const l = limitText(n);
	return l || 'none';
};

// A failed chunk or check in words (for uploadChunks' `failed`): another
// upload replaced this one (NOT_FOUND), or the router couldn't store it
// (UNKNOWN_ERROR). make: the page's own error; what: the file as the page
// calls it; tmp: it's kept in /tmp (which can be full).
export const uploadFailed = (make: (why: string) => unknown, what: string, tmp = false) => (e: unknown): unknown => {
	if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return make(t('sewr.core.upload.replaced', 'Another upload replaced this one on the router: try again'));
	if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) return make(protect('error', t('sewr.core.upload.storing_the_failed_on_the', '{tmp, select, yes {{what, select, image {Storing the image failed on the router (is /tmp full?)} other {Storing the file failed on the router (is /tmp full?)}}} other {{what, select, image {Storing the image failed on the router} other {Storing the file failed on the router}}}}', { what, tmp: tmp ? 'yes' : 'no' })));
	return e;
};

// What the router refused of an upload in words (too_big, no_room,
// incomplete), undefined for any other reply; size: how bytes are said
export function uploadRefusedText(r: unknown, size: (n: number) => string = sizeText): string | undefined {
	const no = refusal(r);
	const x = (r ?? {}) as Record<string, unknown>;
	if (no === 'too_big') return t('sewr.core.upload.too_big', '{max, select, none {Too big for the router} other {Too big for the router (at most {max})}}', { max: atMost(Number(x.max) || 0) });
	if (no === 'no_room') return t('sewr.core.upload.the_router_ran_out_of', 'The router ran out of RAM for the upload ({free} free, {needed} still to come). The upload was removed.', { free: size(Number(x.available) || 0), needed: size(Number(x.needed) || 0) });
	if (no === 'incomplete') return t('sewr.core.upload.incomplete', 'The upload isn\'t complete: upload it again');
	return undefined;
}
